import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { configuration } from '../lib/connection-config.mjs'
import { target, details, installClient, detachClient } from '../lib/clients.mjs'
import { installJson, detachJson } from '../lib/json-setup.mjs'

const read = file => readFileSync(file, 'utf8')
const json = file => JSON.parse(read(file).replace(/^\uFEFF/, ''))

function fixture(t, client) {
  const temp = mkdtempSync(join(tmpdir(), 'COCLON 接入 & QA-'))
  const home = join(temp,'资料库'), folder = join(temp,'剪辑')
  mkdirSync(folder)
  const lib = createLibrary(home)
  const previous = process.env.COCLON_ISOLATED
  process.env.COCLON_ISOLATED = '1'
  t.after(() => {
    if (previous===undefined) delete process.env.COCLON_ISOLATED
    else process.env.COCLON_ISOLATED = previous
    lib.close()
    assert.equal(dirname(realpathSync.native(temp)), realpathSync.native(tmpdir()))
    rmSync(temp,{recursive:true,force:true,maxRetries:5})
  })
  const {owner} = lib
  const projectId = owner('state').projects[0].id
  const connect = (auto=true) => {
    const grant = owner('connect',{name:client, projectId, canRead:true, canPropose:auto, folder:auto ? folder : ''})
    const config = {...configuration(home,grant,client),...details(home,client,grant),hookToken:grant.hookToken}
    return {grant,config}
  }
  const {root} = target(home,client)
  const cursor = client==='cursor'
  assert.equal(root,join(home,cursor ? 'test-cursor/.cursor' : 'test-claude'))
  mkdirSync(root,{recursive:true})
  const mcp = join(root,cursor ? 'mcp.json' : '.claude.json')
  const hooks = join(root,cursor ? 'hooks.json' : 'settings.json')
  const submit = cursor ? 'beforeSubmitPrompt' : 'UserPromptSubmit'
  const stop = cursor ? 'stop' : 'Stop'
  return {lib,owner,temp,home,folder,root,mcp,hooks,submit,stop,connect}
}

for (const client of ['claude','cursor']) {
  test(client+' merges existing hooks, preserves subsequent edits and issues a token-free receipt',t=>{
    const {home,root,mcp,hooks,submit,stop,connect} = fixture(t,client)
    const {config,grant} = connect()
    const other = {command:'unrelated'}
    const handler = client==='cursor' ? other : {hooks:[other]}
    const prior = {hooks:{[submit]:[handler],[stop]:[]},theme:'dark'}
    writeFileSync(mcp,'\uFEFF{\r\n  "id":9007199254740993, "mcpServers":{"old":{"command":"unrelated"}}\r\n}\r\n')
    writeFileSync(hooks,JSON.stringify(prior))
    assert.ok(config.discovery)
    assert.deepEqual(config.files.map(file=>join(root,file)),[mcp,hooks])
    const receipt = installClient(home,config)
    assert.equal(receipt.client,client)
    assert.ok(!JSON.stringify(receipt).includes(grant.hookToken))
    assert.ok(!JSON.stringify(receipt).includes(grant.token))
    assert.deepEqual(json(mcp).mcpServers[config.name], JSON.parse(config.entry))
    const installed = json(hooks)
    const expected = JSON.parse(config.hooks)
    assert.deepEqual(installed.hooks[submit],[handler,...expected.hooks[submit]])
    assert.deepEqual(installed.hooks[stop],expected.hooks[stop])
    if (client==='cursor') assert.equal(installed.version,1)
    assert.throws(()=>installClient(home,config))
    writeFileSync(hooks,read(hooks).replace('"dark"','"light"'))
    writeFileSync(mcp,read(mcp).replace('unrelated','updated'))
    detachClient(home,receipt)
    assert.deepEqual(json(hooks),{...prior,theme:'light'})
    assert.deepEqual(json(mcp).mcpServers,{old:{command:'updated'}})
    assert.ok(read(mcp).startsWith('\uFEFF{\r\n  "id":9007199254740993,'))
    assert.ok(!read(hooks).includes(grant.hookToken))
  })

  test(client+' removes independent grants in either order without removing a different service',t=>{
    const {home,mcp,hooks,connect} = fixture(t,client)
    const a = connect(), b = connect()
    for(const [x,y] of [[a,b],[b,a]]){
      const first = installClient(home,x.config)
      const second = installClient(home,y.config)
      const [keep,remove] = x===a ? [second,first] : [first,second]
      detachClient(home,remove)
      assert.deepEqual(json(mcp),JSON.parse(b.config.json))
      assert.deepEqual(json(hooks),JSON.parse(b.config.hooks))
      detachClient(home,keep)
      assert.ok(!existsSync(hooks) || !read(hooks).includes(b.grant.hookToken))
      assert.ok(!existsSync(mcp) || !read(mcp).includes(b.grant.token))
    }
  })

  test(client+' refuses ambiguous input, changed targets and tampered entries without partial writes',t=>{
    const {temp,home,root,mcp,hooks,connect,submit} = fixture(t,client)
    const {config} = connect()
    assert.throws(()=>installClient(home,{...config,root:temp}))
    const before = '{"theme":"original"}'
    writeFileSync(mcp,before)
    const malformed = [
      '{}{}','[]','{"x":1,"x":2}','{"hooks":{"foo":{},"foo":{}}}','{"__proto__":{}}',
      '{"hooks":null}',JSON.stringify({hooks:{[submit]:{}}}),config.hooks,
      ...(client==='cursor' ? ['{"version":2}'] : ['{/*comment*/}','{"a":true,}'])
    ]
    for(const bad of malformed){
      writeFileSync(hooks,bad)
      assert.throws(()=>installClient(home,config))
      assert.equal(read(mcp),before)
      assert.equal(read(hooks),bad)
    }
    writeFileSync(hooks,before)
    for(const bad of ['{"mcpServers":null}','{"mcpServers":[]}',config.json]){
      writeFileSync(mcp,bad)
      assert.throws(()=>installClient(home,config))
      assert.equal(read(mcp),bad)
      assert.equal(read(hooks),before)
    }
    writeFileSync(mcp,before)
    const receipt = installClient(home,config)
    assert.throws(()=>detachClient(home,{...receipt,root:temp}))
    const saved = read(hooks), prior = read(mcp)
    for(const changed of [prior.replace('COCLON_CONNECTION','MANUALLY_CHANGED'),prior.replace(config.name,'moved')]){
      writeFileSync(mcp,changed)
      assert.throws(()=>detachClient(home,receipt))
      assert.equal(read(mcp),changed)
      assert.equal(read(hooks),saved)
    }
    writeFileSync(mcp,prior)
    const duplicated = json(hooks)
    duplicated.hooks[submit].push(duplicated.hooks[submit][0])
    for(const altered of [saved.replace(/"timeout":\d+/,'"timeout":60'),JSON.stringify(duplicated)]){
      assert.ok(altered!==saved)
      writeFileSync(hooks,altered)
      assert.throws(()=>detachClient(home,receipt))
      assert.equal(read(hooks),altered)
      assert.equal(read(mcp),prior)
    }
    linkSync(hooks,join(root,'backup'))
    assert.throws(()=>installClient(home,connect().config))
    assert.equal(read(mcp),prior)
  })

  test(client+' leaves both files intact if the merged hooks exceed the size limit',t=>{
    const {home,mcp,hooks,connect} = fixture(t,client)
    const {config} = connect()
    const full = '{"data":"'.padEnd(4*1024*1024-2,'z')+'"}'
    writeFileSync(hooks,full)
    assert.throws(()=>installClient(home,config))
    assert.ok(!existsSync(mcp))
    assert.ok(read(hooks)===full)
    writeFileSync(mcp,'{"other":true}')
    assert.throws(()=>installClient(home,config))
    assert.equal(read(mcp),'{"other":true}')
  })

  test(client+' read-only setup never opens or edits hook settings',t=>{
    const {home,mcp,hooks,connect} = fixture(t,client)
    const {config} = connect(false)
    assert.equal(config.discovery,false)
    assert.equal(config.hooks,'')
    assert.equal(config.files.length,1)
    const original = 'invalid; must not be parsed'
    writeFileSync(hooks,original)
    const receipt = installClient(home,config)
    assert.deepEqual(json(mcp),JSON.parse(config.json))
    assert.equal(read(hooks),original)
    detachClient(home,receipt)
    assert.ok(!existsSync(mcp))
    assert.equal(read(hooks),original)
  })
}

test('Claude default layout keeps sibling .claude.json separate from profile settings',t=>{
  const {home,root,hooks,mcp,connect} = fixture(t,'claude')
  const external = join(home,'.claude.json')
  const {config} = connect()
  writeFileSync(mcp,'reserved')
  const receipt = {...installJson(root,config,true),client:'claude'}
  assert.deepEqual(json(external),JSON.parse(config.json))
  assert.deepEqual(json(hooks),JSON.parse(config.hooks))
  assert.equal(read(mcp),'reserved')
  assert.throws(()=>detachJson(root,receipt,false))
  detachJson(root,receipt,true)
  assert.ok(!existsSync(external))
  assert.ok(!existsSync(hooks))
  assert.equal(read(mcp),'reserved')
})

test('Cursor keeps JSONC comments, trailing commas and unrelated entries through setup and removal',t=>{
  const {home,mcp,hooks,connect} = fixture(t,'cursor')
  const a = '{\n// personal\n"mcpServers":{"other":{"command":"demo"}, /*keep*/},\n}\n'
  const b = '{\n"version":1,"hooks":{\n"beforeSubmitPrompt":[{"command":"demo"}, /*keep*/],\n"stop":[/*empty*/],},\n}\n'
  writeFileSync(mcp,a)
  writeFileSync(hooks,b)
  const receipt = installClient(home,connect().config)
  const added = read(hooks)
  writeFileSync(hooks,added.replace('"timeout"','/*my annotation*/"timeout"'))
  assert.throws(()=>detachClient(home,receipt))
  assert.ok(read(hooks).includes('/*my annotation*/'))
  writeFileSync(hooks,added)
  detachClient(home,receipt)
  assert.equal(read(mcp),a)
  assert.equal(read(hooks),b)
})

test('Cursor can submit while the library is write-locked and receives no model context',async t=>{
  const {home,folder,owner,connect}=fixture(t,'cursor')
  const {grant,config}=connect()
  const {command,args:[flag,adapter]}=JSON.parse(config.entry)
  const blocker=new DatabaseSync(join(home,'library.sqlite'))
  const event={hook_event_name:'beforeSubmitPrompt',conversation_id:'lock-test',workspace_roots:[folder],prompt:'请记住我叫小周'}
  try{
    blocker.exec('BEGIN IMMEDIATE')
    const result=spawnSync(command,[flag,adapter,'hook',home,grant.hookToken],
      {input:JSON.stringify(event),encoding:'utf8',windowsHide:true,timeout:2200})
    assert.equal(result.status,0)
    assert.equal(result.stderr,'')
    assert.deepEqual(JSON.parse(result.stdout),{continue:true})
    assert.equal(owner('list',{status:'pending'}).count,0)
  }finally{blocker.close()}
  for(let i=0;i<120 && !owner('list',{status:'pending'}).count;i++)await new Promise(r=>setTimeout(r,25))
  assert.equal(owner('list',{status:'pending'}).count,1)
})

test('Cursor adapter accepts one authorized workspace only, groups the end signal and respects owner review and revocation',async t=>{
  const {lib,home,folder,temp,owner,mcp,hooks,connect} = fixture(t,'cursor')
  const {grant,config} = connect()
  const receipt = installClient(home,config)
  owner('rememberSetup',receipt)
  const other = folder+'-outside', inside = join(folder,'subproject')
  mkdirSync(other)
  mkdirSync(inside)
  const entry = json(mcp).mcpServers[config.name]
  const [flag,adapter] = entry.args
  const installed = json(hooks).hooks
  const input = '以后拍摄短片时，我喜欢自然光。'
  const submit = {hook_event_name:'beforeSubmitPrompt',conversation_id:'test',prompt:input,cwd:folder}
  const stop = {hook_event_name:'stop',conversation_id:'test',last_assistant_message:'我偏爱照片用荧光色。'}
  function dispatch(event,workspace_roots) {
    const command = installed[event.hook_event_name][0].command
    assert.ok(command.includes(adapter.replaceAll('\\','/')))
    assert.ok(command.endsWith(' '+grant.hookToken))
    const run = spawnSync(entry.command,[flag,adapter,'hook',home,grant.hookToken],{
      input:JSON.stringify({...event,workspace_roots}),encoding:'utf8',cwd:temp,windowsHide:true,timeout:15000
    })
    assert.equal(run.status,0)
    assert.equal(run.stderr,'')
    assert.deepEqual(JSON.parse(run.stdout),event===stop ? {} : {continue:true})
  }
  const pending = ()=>owner('list',{status:'pending'})
  for(const roots of [undefined,[],[other],[folder,other],['.']]) dispatch(submit,roots)
  assert.equal(pending().count,0)
  assert.equal(owner('state').links[0].lastHook,null)
  dispatch(submit,[inside])
  dispatch(submit,[inside])
  for(let i=0;i<120 && !pending().count;i++)await new Promise(r=>setTimeout(r,25))
  assert.equal(pending().count,1)
  const row = owner('detail',pending().items[0])
  assert.equal(row.evidence,input)
  const agent = lib.bind(grant.token)
  const recall = ()=>agent.recall({query:'自然光'})
  assert.deepEqual(recall(),[])
  const old = Date.now
  const nudge = ()=>{
    const clock = old()+3000
    Date.now = ()=>clock
    try { return owner('tick',{allowAlert:true}).alert }
    finally { Date.now=old }
  }
  dispatch(stop,[folder,other])
  assert.equal(nudge(),undefined)
  dispatch(stop,[folder])
  let alert
  for(let i=0;i<120 && !(alert=nudge());i++)await new Promise(r=>setTimeout(r,25))
  assert.equal(alert.count,1)
  assert.equal(nudge(),undefined)
  const body = '短片外景保留自然光。'
  const approved = owner('decide',{id:row.id,revision:row.revision,action:'approve',scope:'project',changes:{body}})
  assert.deepEqual(recall().map(item=>item.body),[body])
  assert.ok(!JSON.stringify(recall()).includes(input))
  owner('decide',{id:row.id,revision:approved.revision,action:'undo'})
  assert.deepEqual(recall(),[])
  const count = pending().count
  detachClient(home,receipt)
  owner('revoke',{id:grant.id})
  assert.ok(!existsSync(mcp) && !existsSync(hooks))
  assert.throws(recall,{statusCode:403})
  dispatch({...submit,prompt:'我偏好短片保留原声。'},[folder])
  assert.equal(pending().count,count)
  assert.deepEqual(owner('state').links,[])
})
