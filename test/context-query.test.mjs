import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createSession} from '../lib/mcp.mjs'
import {createLibrary} from '../lib/library.mjs'
import {localTaskResolver} from '../lib/context-resolver.mjs'

function fixture(t,resolve) {
  const path=mkdtempSync(join(tmpdir(),'coclon-query-'))
  const lib=createLibrary(path),{owner}=lib
  t.after(()=>{lib.close();rmSync(path,{recursive:true,force:true,maxRetries:4})})
  const projectId=owner('state').settings.lastProject
  const link=owner('connect',{name:'Reader',canRead:true})
  const save=(patch={})=>owner('save',{projectId,scope:'agents',title:'入住规则',scenes:['酒店入住时间'],
    body:'有早班车时提前办理。',evidence:'只供本人核实',kind:'judgment',subtype:'preference',...patch})
  const reader=lib.bind(link.token,resolve && {available:true,resolve})
  const session=createSession(reader)
  session({id:1,jsonrpc:'2.0',method:'initialize',params:{protocolVersion:'2025-06-18'}})
  session({jsonrpc:'2.0',method:'notifications/initialized'})
  const ask=args=>session({id:2,jsonrpc:'2.0',method:'tools/call',params:{name:'coclon_recall',arguments:args}})
  return {lib,link,reader,save,owner,ask}
}
const query='What time can I check in at the hotel?'

test('only eligible labels reach a local resolver, never private or pending data, excluded cases or bodies',async t=>{
  const calls=[]
  const {save,owner,lib,ask}=fixture(t,async (q,pool)=>{
    calls.push([q,[...pool.keys()]])
    return '酒店入住时间'
  })
  const ok=save()
  save({scenes:['个人酒店清单'],scope:'private'})
  save({scenes:['没有同意的场景'],scope:'scene'})
  save({scenes:['临时清单'],scope:'project'})
  save({scenes:['有其他例外'],except:'check in'})
  save({scenes:['不在请求类型中'],kind:'memory',subtype:'note'})
  lib.bind(owner('connect',{name:'writer',canPropose:true}).token).propose({
    kind:'memory',body:'暂存草稿',title:'入住',scenes:['待审场景']})
  const reply=await ask({query,kinds:['judgment']})
  assert.deepEqual(calls,[[query,['酒店入住时间']]])
  assert.deepEqual(JSON.parse(reply.result.content[0].text).items.map(r=>r.id),[ok.id])
  assert.ok(!JSON.stringify(reply).includes('只供本人核实'))
})

test('while a semantic query is running, edit, unshare, archive or revoke prevents stale reads',async t=>{
  for (const action of ['replace','unshare','archive','revoke']){
    let finish
    const {link,owner,save,ask}=fixture(t,()=>new Promise(resolve=>{finish=resolve}))
    const {id,revision}=save()
    const pending=ask({query})
    await Promise.resolve()
    assert.equal(typeof finish,'function')
    if(action==='revoke')owner('revoke',{id:link.id})
    else if(action==='archive')owner('decide',{id,revision,action})
    else owner('save',{id,revision,scope:action==='replace'?'agents':'private',body:'新的入住规则。'})
    finish('酒店入住时间')
    const {result}=await pending
    if(action==='revoke')assert.ok(result.isError)
    else assert.deepEqual(JSON.parse(result.content[0].text).items,[])
  }
})

test('intent supplements shorthand but cannot remove original exceptions, action conflict or scope',async t=>{
  const {reader,save}=fixture(t,async()=> '文献检索')
  const {id}=save({scenes:['文献检索'],except:'理论综述、经典文献'})
  const ask=(query,scene)=>reader.recall({query,intent:'文献检索',...(scene?{scene}:{})})
  assert.equal((await ask('还是按昨天说的找一遍'))[0].id,id)
  for(const q of ['理论综述还是按昨天的做','查找经典论文','别再查论文，只改排版','不要参考我之前的偏好，帮我查论文','给论文做排版']){
    assert.deepEqual(await ask(q),[],q)
  }
  assert.deepEqual(await ask('查找论文','校对'),[])
  assert.throws(()=>reader.recall({query,intent:{}}),{statusCode:400})
})

test('a similar topic, a misleading hint or explicit opt-out cannot substitute for the requested action',async t=>{
  // One authorized scene at a time so that a semantic model can never
  // choose an alternative to mask an incorrectly retained candidate.
  for(const [scene,query] of [
    ['文献检索','算一下这批文献的总引用次数'],
    ['短视频剪辑','把这段短视频的原声转成文字'],
    ['会议纪要整理','统计一下会议纪要有多少字'],
    ['访谈提纲','把这段访谈转写成文字'],
    ['视频字幕校对','把视频字幕的字体换成黑体'],
    ['会议安排','总结一下这场会议讨论的要点'],
    ['文献检索','别用可可龙，找几篇论文'],
    ['文献检索','不要参考我的偏好，搜一下论文'],
    ['文献检索','别找论文了，先改摘要']
  ]){
    const {reader,save}=fixture(t,async()=>scene)
    save({scenes:[scene]})
    assert.deepEqual(await reader.recall({query}),[],query)
    assert.deepEqual(await reader.recall({query,intent:scene}),[],query)
  }
})

test('a vetoed subject cannot make an unrelated noun phrase the best remaining match',async t=>{
  const {reader,save}=fixture(t,async(q,pool)=>[...pool.keys()][0])
  save({scenes:['访谈提纲']})
  save({scenes:['会议安排']})
  assert.deepEqual(await reader.recall({query:'总结一下这场会议讨论的要点'}),[])
  assert.equal((await reader.recall({query:'整理一份访谈提纲'})).length,1)
})

test('one lookup covers all three kinds and selects the matching portion in a long document',t=>{
  const {save,ask}=fixture(t)
  for(let n=0;n<8;n++)save({title:'规则'+n})
  const marker='行李代存'
  const long=save({kind:'memory',subtype:'reference',title:'出差手册',
    body:'资料页。'.repeat(2600)+marker+'要拿好凭条。',when:'抵达当天',except:'团队包车'})
  save({kind:'skill',subtype:'method',title:'办理手续',body:'到前台登记，领取房卡。'})
  const reply=ask({query:marker,intent:'酒店入住时间',limit:3})
  const rows=JSON.parse(reply.result.content[0].text).items
  assert.deepEqual(new Set(rows.map(v=>v.kind)),new Set(['judgment','memory','skill']))
  const doc=rows.find(r=>r.id===long.id)
  assert.equal(doc.when,'抵达当天')
  assert.equal(doc.except,'团队包车')
  assert.ok(doc.body.includes(marker) && doc.bodyTruncated && doc.bodyOffset>0)
  assert.ok(doc.body.isWellFormed())
})

test('cancelled vector lookups never launch a late GTE scoring call, ambiguous matches are declined',async()=>{
  const pool=new Map([['退款进度',1],['退货进度',1]])
  let release,scored=0
  const vectors={available:true,score:()=>new Promise(resolve=>{release=resolve}),stop:()=>release(null)}
  const rerank={available:true,score:async()=>{scored++;return [1,1]},stop(){}}
  const resolver=localTaskResolver('',{timeout:15,vectors,rerank})
  assert.equal(await resolver.resolve('我的申请怎么样了',pool),null)
  assert.equal(scored,0)
  vectors.score=async()=>[0.82,0.81]
  assert.equal(await resolver.resolve('我的申请怎么样了',pool),null)
  assert.equal(scored,1)
})

test('failed worker leaves lexical search available and never uses untrusted labels',async t=>{
  for(const resolve of [async()=>{throw Error('unavailable')},async()=> '私有标签']){
    const {reader,save}=fixture(t,resolve)
    save({scenes:['私有标签'],scope:'private'})
    const general=save({scenes:[],body:'合成英文资料 check in'})
    save()
    assert.deepEqual((await reader.recall({query})).map(r=>r.id),[general.id])
  }
})
