import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { createSession } from '../lib/mcp.mjs'
import { spawnSync } from 'node:child_process'
import { configuration } from '../lib/connection-config.mjs'

const task = '帮我搜一下这方面的论文'
const rule = {
  kind:'judgment', subtype:'preference', title:'选材要求', scenes:['文献检索'],
  body:'只看近期顶刊，附上中文摘要。', except:'理论综述、经典文献', evidence:'private-canary',
}

function setup(t) {
  const path = mkdtempSync(join(tmpdir(),'coclon-task-'))
  const lib = createLibrary(path), owner = lib.owner
  t.after(() => { lib.close(); rmSync(path,{recursive:true,force:true,maxRetries:3}) })
  const projectId = owner('state').projects[0].id
  const connect = (name,extra={}) => owner('connect',{name,canRead:true,...extra})
  const writer = lib.bind(connect('A',{canRead:false,canPropose:true}).token)
  const grant = connect('B')
  const reader = lib.bind(grant.token)
  const approve = p => owner('decide',{id:p.id,revision:p.revision,action:'approve',scope:'agents'})
  const save = (extra={}) => owner('save',{projectId,scope:'agents',...rule,...extra})
  return {path,lib,owner,grant,connect,writer,reader,approve,save}
}

test('a second Agent can query an approved task in its own words without learning a scene ID', t => {
  const {writer,reader,approve,owner} = setup(t)
  const request = createSession(reader)
  const send = (method,params,id) => request({jsonrpc:'2.0',id,method,params})
  const intro=send('initialize',{protocolVersion:'2025-06-18'},1).result.instructions
  assert.match(intro,/无需指定场景/)
  assert.match(intro,/不额外复述偏好/)
  send('notifications/initialized',{})
  const spec=send('tools/list',{},10).result.tools.find(t=>t.name==='coclon_recall')
  assert.match(spec.inputSchema.properties.query.description,/动作和对象/)
  assert.match(spec.inputSchema.properties.scene.description,/省略/)
  const recall = (query,extra={}) => {
    const result = send('tools/call',{name:'coclon_recall',arguments:{query,...extra}},2).result
    assert.ok(!result.isError)
    return JSON.parse(result.content[0].text).items
  }
  const suggestion = writer.propose(rule)
  assert.deepEqual(recall(task),[])
  const v = approve(suggestion)
  for (const query of [task,'检索相关文献','请找几篇近期论文','文献检索']) {
    const hits = recall(query)
    assert.equal(hits.length,1,query)
    assert.equal(hits[0].id,v.id)
    assert.equal(hits[0].body,rule.body)
    assert.equal(hits[0].except,rule.except)
    assert.ok(!JSON.stringify(hits).includes('private-canary'))
  }
  assert.deepEqual(recall('帮我做论文排版'),[])
  assert.deepEqual(recall('为理论综述找论文'),[])
  assert.deepEqual(recall('请找几篇经典论文'),[])
  assert.deepEqual(recall(task,{scene:'逐条回复审稿人'}),[])
  assert.deepEqual(recall(task,{kinds:['skill']}),[])
  const corrected = owner('save',{id:v.id,revision:v.revision,scope:'agents',body:'经典理论不限年份。'})
  assert.deepEqual(recall(task).map(row=>row.body),[corrected.body])
  const restored = owner('decide',{id:v.id,revision:corrected.revision,action:'undo'})
  assert.deepEqual(recall(task).map(row=>row.body),[rule.body])
  owner('decide',{id:v.id,revision:restored.revision,action:'archive'})
  assert.deepEqual(recall(task),[])
})

test('specific tasks beat generic keyword hits without admitting a scene for a different task', t => {
  const {reader,save} = setup(t)
  const ruleA = save({scenes:['会议纪要审核'],title:'逐项确认',body:'逐条核对责任人与日期。'})
  save({scenes:['会议纪要翻译'],title:'翻译格式',body:'英文在后。'})
  save({scenes:[],title:'会议',body:'审核会议纪要时先准备好原文。'})
  const query = '帮忙审核一下今天的会议纪要'
  assert.deepEqual(reader.recall({query,limit:1}).map(v=>v.id),[ruleA.id])
  assert.equal(reader.recall({query}).length,2)
  assert.deepEqual(reader.recall({query:'给我安排一次电话会议'}).filter(v=>v.scenes.length),[])
})

test('sharing only a subject or action does not make a different task relevant after an edit or undo', t => {
  const {reader,owner,save} = setup(t)
  const a = save({scenes:['订单归档'],title:'归档顺序',body:'按门店保存。'})
  const b = save({scenes:['照片归档'],title:'归档顺序',body:'按月份保存。'})
  const ids = query => reader.recall({query}).map(v=>v.id)
  const check = () => {
    assert.deepEqual(ids('帮我把这批订单归档'),[a.id])
    assert.deepEqual(ids('给这批照片加上水印'),[])
    assert.deepEqual(new Set(ids('归档')),new Set([a.id,b.id]))
    assert.deepEqual(ids('月份'),[b.id])
  }
  check()
  const edited = owner('save',{id:b.id,revision:b.revision,scope:'agents',body:'按年份和月份保存。'})
  check()
  owner('decide',{id:b.id,revision:edited.revision,action:'undo'})
  check()
})

test('a compound word remains a single alias inside a longer phrase', t => {
  const {reader,save} = setup(t)
  const matching = save({scenes:['邮件翻译'],title:'译文语气',body:'自然口语。'})
  save({scenes:['简历翻译'],title:'翻译',body:'英文在前。'})
  assert.deepEqual(reader.recall({query:'帮我翻译这封电邮'}).map(v=>v.id),[matching.id])
})

test('task matching never upgrades reminder, project, scene or new connection permissions', t => {
  const {lib,owner,grant,connect,writer,reader,save} = setup(t)
  const target = save()
  const next = lib.bind(connect('C').token)
  save({scope:'private',body:'仅自己可见。'})
  save({scope:'project',body:'仅项目可见。'})
  save({scope:'scene',body:'仅场景可见。'})
  assert.throws(()=>writer.recall({query:task}),{statusCode:403})
  assert.deepEqual(next.recall({query:task}),[])
  assert.deepEqual(reader.recall({query:task}).map(v=>v.id),[target.id])
  assert.deepEqual(reader.recall({query:'private-canary'}),[])
  assert.deepEqual(reader.recall({query:'文献检索'}).map(v=>v.id),[target.id])
  const scoped = lib.bind(connect('D',{scenes:rule.scenes}).token)
  assert.deepEqual(scoped.recall({query:task}),[])
  assert.equal(scoped.recall({query:'文献检索'})[0].projectId,'scene')
  owner('revoke',{id:grant.id})
  assert.throws(()=>reader.recall({query:task}),{statusCode:403})
})

test('a task travels through two desktop MCP adapter processes after owner approval', t => {
  const {path,connect,approve,grant} = setup(t)
  function call(link,client,name,args) {
    const {command,args:argv,env} = JSON.parse(configuration(path,link,client).entry)
    const input = [
      {id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},
      {method:'notifications/initialized'},
      {id:2,method:'tools/call',params:{name,arguments:args}},
    ].map(frame=>JSON.stringify({jsonrpc:'2.0',...frame})).join('\n')+'\n'
    const out = spawnSync(command,argv,{input,env,cwd:path,encoding:'utf8',windowsHide:true,timeout:10000})
    assert.ifError(out.error)
    assert.equal(out.status,0)
    assert.ok(!(out.stdout+out.stderr).includes(rule.evidence))
    const {id,result} = JSON.parse(out.stdout.trim().split('\n').at(-1))
    assert.equal(id,2)
    assert.ok(!result.isError)
    return JSON.parse(result.content[0].text)
  }
  const source = connect('A MCP',{canRead:false,canPropose:true})
  const draft = call(source,'claude','coclon_propose',rule)
  const recall = () => call(grant,'hermes','coclon_recall',{query:task}).items
  assert.deepEqual(recall(),[])
  const saved = approve(draft)
  assert.deepEqual(recall().map(v=>v.id),[saved.id])
})
