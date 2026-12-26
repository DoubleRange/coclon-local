import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLibrary} from '../lib/library.mjs'
import {relatedDocument} from '../lib/documents.mjs'

const keep={model:'decision-model',answers:{retain:{
  type:'choice',choice:'keep',confidence:0.95,probabilities:{keep:0.97,skip:0.01,uncertain:0.02}
}}}
const meta={title:'产品设计理念',subtype:'preference',scenes:['产品设计']}
const old='产品设计应当简洁，尽量让重复操作自动化。'
const quote='产品设计也要从第一性原理出发，给未来的模型留出空间。'
const draft='产品设计应从第一性原理出发。\n\n- 保持简洁，尽量让重复操作自动化。\n- 为未来的模型留出空间。'
function setup(t,documents=true){
  const cwd=mkdtempSync(join(tmpdir(),'coclon-doc-'))
  const lib=createLibrary(cwd), owner=lib.owner
  t.after(()=>{lib.close();rmSync(cwd,{recursive:true,force:true,maxRetries:3})})
  const since=Date.now()-1
  const connect=name=>{
    const link=owner('connect',{name,automatic:true,canPropose:true,allWorkspaces:true,client:name})
    owner('rememberSetup',{id:link.id,client:name,localSession:name==='codex',eventsOnly:true})
    return link
  }
  const agent=connect('codex')
  owner('judgeMode',{since,documents})
  const detail=value=>owner('detail',{id:value.id})
  const decide=(v,action='approve',extra={})=>owner('decide',{id:v.id,revision:v.revision,action,scope:'private',...extra})
  const save=(body=old,extra={})=>owner('save',{projectId:owner('state').projects[0].id,kind:'judgment',...meta,body,scope:'private',...extra})
  function prepare(prompt=quote,result=meta,link=agent) {
    const event={session_id:'synthetic',hook_event_name:'UserPromptSubmit',cwd,prompt}
    if(link===agent)lib.captureLocal(link.id,event)
    else lib.capture(link.hookToken,event)
    const {id,body}=owner('decisionInput',{since})
    assert.equal(body,prompt)
    assert.deepEqual(Object.keys(owner('decisionResult',{id,result:keep})).sort(),['body','id','names'])
    const request={id,result}
    const context=owner('documentContext',request)
    assert.deepEqual(owner('documentContext',request),{})
    const finish=document=>owner('finishOrganization',{...request,document})
    return {context,finish}
  }
  return {lib,owner,detail,decide,save,prepare,agent,connect}
}
const response={action:'update',body:draft,scope:'project',targetId:'forged',evidence:'forged'}
test('a new standalone draft keeps the actual original, and can be edited before approval',t=>{
  const {prepare,decide,detail}=setup(t)
  const next=prepare(quote,{...meta,markdown:'产品设计从第一性原理出发，为未来的模型留出空间。'})
  assert.deepEqual(next.context,{})
  const pending=detail(next.finish(null))
  assert.ok(pending.organizedDraft)
  assert.equal(pending.evidence,quote)
  assert.equal(pending.status,'pending')
  const saved=decide(pending,'approve',{changes:{body:'## 设计原则\n\n'+pending.body}})
  assert.deepEqual(saved.sources.map(s=>s.text),[quote])
  assert.match(saved.body,/^## 设计原则/)
})
test('only one approved body goes to a custom organizer. Two sources remain private and edits are reversible',t=>{
  const {lib,owner,detail,decide,save,prepare}=setup(t)
  const reader=owner('connect',{name:'reader',canRead:true,automatic:true})
  const prior=save(old,{evidence:'一条手写的私人备注',group:'内部工作',scope:'agents',when:'构思',except:'定稿'})
  const next=prepare()
  assert.deepEqual(next.context,{body:old})
  const entry=detail(next.finish(response))
  assert.equal(entry.targetId,prior.id)
  assert.equal(entry.documentRevision,true)
  assert.equal(entry.body,draft)
  assert.equal(entry.evidence,quote)
  assert.equal(entry.status,'pending')
  assert.equal(detail(prior).body,old)
  const saved=decide(entry,'approve',{scope:'agents'})
  assert.equal(saved.id,prior.id)
  assert.deepEqual(saved.sources.map(x=>x.text),[old,quote])
  assert.equal(saved.evidence,prior.evidence)
  assert.equal(saved.except,'定稿')
  assert.equal(owner('list',{query:'第一性原理出发，给',status:'active'}).count,1)
  const hits=lib.bind(reader.token).recall({query:'产品设计',scene:'产品设计'})
  assert.equal(hits[0].body,draft)
  assert.ok(!JSON.stringify(hits).includes('备注'))
  assert.equal(hits[0].sources,undefined)
  const back=decide(saved,'undo')
  assert.equal(back.body,old)
  assert.deepEqual(back.sources.map(s=>s.text),[old])
})
test('no existing grant, no old text, no authority to return an unsolicited revision',t=>{
  const {prepare,save,detail}=setup(t,false)
  save()
  const {context,finish}=prepare()
  assert.deepEqual(context,{})
  const entry=detail(finish(response))
  assert.equal(entry.body,quote)
  assert.equal(entry.targetId,undefined)
})
test('ambiguity, sensitive body, private veto, conflicting scenes, and skills are not sent',t=>{
  const {prepare,save}=setup(t)
  save(old,{evidence:'仅供本机使用，不要外发'})
  function check(...args){
    const job=prepare(...args)
    assert.deepEqual(job.context,{})
    job.finish(null)
  }
  check()
  save(old+' 邮箱 abc@example.com',{title:'视频分镜设计',scenes:['视频分镜']})
  check('视频分镜设计要交代环境。',{...meta,title:'视频分镜设计',scenes:['视频分镜']})
  save(old+' 注重效率。')
  check()
  check(quote,{...meta,scenes:['产品上线']})
  check(quote,{...meta,subtype:'method'})
})
test('pause, provider failure and stale revisions never replace the existing document',t=>{
  const {prepare,save,detail,owner}=setup(t)
  const prior=save()
  const initial=prepare()
  owner('pauseCapture',{paused:true})
  assert.deepEqual(initial.finish(response),{})
  owner('pauseCapture',{paused:false})
  const failed=prepare(quote+' 尽量保持简单。')
  assert.deepEqual(failed.context,{body:old})
  assert.equal(detail(failed.finish(null)).targetId,undefined)
  const next=prepare()
  const edited=save(old+' 手动修正。',{id:prior.id,revision:prior.revision})
  const entry=detail(next.finish(response))
  assert.equal(entry.body,quote)
  assert.equal(entry.targetId,undefined)
  assert.equal(detail(prior).body,edited.body)
})
test('saving the quote separately never carries another document into history, even after a concurrent edit',t=>{
  const {prepare,save,detail,owner,decide}=setup(t)
  const prior=save()
  const pending=detail(prepare().finish(response))
  const edited=save(old+' 手动修正。',{id:prior.id,revision:prior.revision})
  assert.throws(()=>decide(pending),{statusCode:409})
  assert.equal(detail(pending).documentRevision,true)
  const separate=decide(pending,'approve',{separate:true})
  assert.equal(separate.body,quote)
  assert.equal(separate.scope,'private')
  assert.equal(separate.targetId,undefined)
  assert.equal(owner('version',{id:separate.id,revision:1}).body,quote)
  assert.equal(decide(separate,'undo').body,quote)
  assert.equal(detail(prior).body,edited.body)
})
test('retelling the same idea from another agent does not create another document',t=>{
  const {prepare,save,owner,connect}=setup(t)
  save()
  const repeated=prepare(old,meta,connect('cursor'))
  assert.deepEqual(repeated.context,{})
  assert.equal(repeated.finish(response).duplicate,true)
  assert.equal(prepare().finish({action:'unchanged'}).duplicate,true)
  assert.equal(owner('list',{status:'pending'}).count,0)
})
test('documents can grow without a scene or a prescribed taxonomy',t=>{
  const {prepare,save,detail,decide}=setup(t)
  const personal={subtype:'experience',title:'第一次登山',scenes:[]}
  const prior=save('我第一次登山时看到了日出。',personal)
  const update=prepare('我第一次登山时，队友在山顶递给我一杯热茶。',personal)
  assert.deepEqual(update.context,{body:prior.body})
  const merged=decide(detail(update.finish({action:'update',body:'第一次登山时，我在山顶看到了日出，队友递给我一杯热茶。'})))
  assert.equal(merged.id,prior.id)
  assert.equal(merged.scope,'private')
  assert.deepEqual(merged.scenes,[])
  assert.equal(merged.sources.length,2)
})
test('a different inferred label does not split complementary ideas or edit installed skills',t=>{
  const {prepare,save,detail,decide}=setup(t)
  const prior=save(old,{title:'设计偏好：简洁与自动化',scenes:[]})
  const method={title:'产品设计的第一性原理与结构优雅',subtype:'method',scenes:['产品设计原则确立']}
  const update=prepare(quote,method)
  assert.deepEqual(update.context,{body:old})
  const merged=decide(detail(update.finish(response)))
  assert.equal(merged.kind,prior.kind)
  assert.equal(merged.id,prior.id)
  assert.equal(merged.body,draft)
  save('摄影笔记需要具体例子。',{kind:'skill',subtype:'method',title:'摄影笔记',scenes:[]})
  assert.deepEqual(prepare('摄影笔记还要有光圈和焦距。',{title:'摄影笔记',subtype:'method',scenes:[]}).context,{})
})
test('generic self-description and project-specific exceptions cannot link unrelated material',()=>{
  const prior={subtype:'experience',title:'我的经历',preview:'在公司工作期间我曾经考虑辞职，原因是长期加班。',scenes:'[]'}
  assert.equal(relatedDocument([prior],{...prior,scenes:[]},'我曾经暑假去爬山，沿途有好多蒲公英。'),null)
  assert.equal(relatedDocument([{...meta,preview:old,scenes:JSON.stringify(meta.scenes)}],{...meta,subtype:'decision'},quote),null)
})
