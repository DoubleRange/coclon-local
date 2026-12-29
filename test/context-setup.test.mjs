import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLibrary} from '../lib/library.mjs'
import {enableContext,enableReminders} from '../lib/detect.mjs'
import {detachClient} from '../lib/clients.mjs'

const ids=['codex','claude','cursor','hermes','dsh']
function fixture(t,installed=ids){
  const prev=process.env.COCLON_ISOLATED
  process.env.COCLON_ISOLATED='1'
  const home=mkdtempSync(join(tmpdir(),'coclon-context-setup-'))
  const lib=createLibrary(home),{owner}=lib
  t.after(()=>{
    if(prev===undefined)delete process.env.COCLON_ISOLATED
    else process.env.COCLON_ISOLATED=prev
    lib.close()
    rmSync(home,{recursive:true,force:true,maxRetries:4})
  })
  const bin=join(home,'test-bin')
  mkdirSync(bin)
  for(const id of installed)writeFileSync(join(bin,id+'.cmd'),'never run')
  const revoke=({id})=>{
    detachClient(home,owner('setup',{id}))
    owner('revoke',{id})
  }
  const links=()=>owner('state').links
  return {lib,home,owner,links,revoke}
}

test('one consent adds independent read-only context to all five reminders, never extending old shares',t=>{
  const {home,lib,owner,links,revoke}=fixture(t)
  assert.throws(()=>enableContext(home,owner,{ids}))
  assert.throws(()=>enableContext(home,owner,{confirm:true,ids:['codex','invalid']}))
  assert.equal(links().length,0)
  const oldReader=owner('connect',{name:'manual',client:'other',canRead:true})
  const save=body=>owner('save',{title:body,body,kind:'judgment',subtype:'preference',scope:'agents',
    projectId:owner('state').settings.lastProject})
  const previous=save('海报默认使用深色背景。')
  const reminders=enableReminders(home,owner,{confirm:true,ids})
  assert.ok(reminders.results.every(r=>r.status==='installed'))
  const alerts=links().filter(v=>v.eventsOnly)
  assert.equal(alerts.length,5)
  const hooks=()=>['test-client/hooks.json','test-cursor/.cursor/hooks.json','test-claude/settings.json']
    .map(path=>readFileSync(join(home,path),'utf8'))
  const before=hooks(),tokens=[]
  const track=(op,args)=>{
    const value=owner(op,args)
    if(op==='connect')tokens.push(value.token)
    return value
  }
  const result=enableContext(home,track,{confirm:true,ids:[...ids,...ids],canPropose:true,scenes:['海报']})
  assert.deepEqual(result.results.map(r=>r.status),Array(5).fill('installed'))
  assert.equal(tokens.length,5)
  for(const token of tokens)assert.ok(!JSON.stringify(result).includes(token))
  assert.ok(enableContext(home,owner,{confirm:true,ids}).results.every(r=>r.status==='existing'))
  assert.deepEqual(hooks(),before)
  assert.deepEqual(links().filter(l=>l.eventsOnly),alerts)
  const readers=links().filter(l=>!l.eventsOnly && l.id!==oldReader.id)
  assert.equal(readers.length,5)
  assert.ok(readers.every(l=>l.installed && l.canRead && !l.canPropose && !l.discovery && l.automatic && !l.scenes.length))
  const current=save('海报印刷前核对出血尺寸。')
  for(const token of tokens){
    const reader=lib.bind(token)
    assert.deepEqual(reader.recall({query:'海报'}).map(r=>r.id),[current.id])
    assert.throws(()=>reader.propose({title:'标题',body:'海报正文',kind:'judgment'}),{statusCode:403})
  }
  assert.deepEqual(owner('detail',previous).readers,[oldReader.id])
  for(const reader of readers)revoke(reader)
  assert.deepEqual(hooks(),before)
  assert.deepEqual(links().filter(l=>l.eventsOnly),alerts)
  for(const token of tokens)assert.throws(()=>lib.bind(token),{statusCode:403})
  for(const alert of alerts)revoke(alert)
})

test('owner adds only checked readers, undo restores the previous snapshot and stale grants fail',t=>{
  const {owner,lib}=fixture(t)
  const connect=name=>owner('connect',{name,client:'other',canRead:true})
  const a=connect('A')
  const create={title:'海报配色',body:'海报默认使用深色背景。',kind:'judgment',subtype:'preference',
    scope:'agents',projectId:owner('state').settings.lastProject}
  const first=owner('save',create)
  const b=connect('B')
  const edit=(row,patch)=>owner('save',{id:row.id,revision:row.revision,scope:'agents',...patch})
  const edited=edit(first,{title:'海报底色'})
  assert.deepEqual(edited.readers,[a.id])
  const checked=[b.id]
  const late=connect('C')
  const shared=edit(edited,{confirmedReaders:checked})
  assert.deepEqual(shared.readers,[a.id,b.id])
  assert.deepEqual(lib.bind(b.token).recall({query:'海报'}).map(r=>r.id),[first.id])
  assert.deepEqual(lib.bind(late.token).recall({query:'海报'}),[])
  const restored=owner('decide',{id:shared.id,revision:shared.revision,action:'undo'})
  assert.deepEqual(restored.readers,[a.id])
  assert.deepEqual(lib.bind(b.token).recall({query:'海报'}),[])
  owner('revoke',{id:b.id})
  for(const confirmedReaders of [checked,[],[late.id,late.id],'all'])
    assert.throws(()=>edit(restored,{confirmedReaders}),{statusCode:409})
  assert.throws(()=>edit(restored,{confirmedReaders:[late.id],scope:'private'}))
  assert.throws(()=>edit(restored,{confirmedReaders:[late.id],subtype:'insight'}))
  assert.deepEqual(owner('detail',first).readers,[a.id])
  const snapshot=owner('save',{...create,body:'海报排版采用两栏。',confirmedReaders:[a.id]})
  assert.deepEqual(snapshot.readers,[a.id])
})

test('skip manually connected clients, report missing clients and preserve unrelated settings on failure',t=>{
  const {home,owner,links}=fixture(t,['codex','cursor','claude'])
  const manual=owner('connect',{client:'codex',name:'已有手动连接',canRead:true})
  const root=join(home,'test-cursor','.cursor')
  mkdirSync(root,{recursive:true})
  const path=join(root,'mcp.json')
  writeFileSync(path,'broken')
  const result=enableContext(home,owner,{confirm:true,ids:['codex','cursor','claude','hermes']})
  assert.deepEqual(result.results.map(r=>[r.client,r.status]),[
    ['codex','existing'],['claude','installed'],['cursor','failed'],['hermes','failed']])
  assert.deepEqual(links().map(l=>l.client).sort(),['claude','codex'])
  assert.ok(links().some(l=>l.id===manual.id))
  assert.ok(result.results.filter(r=>r.status==='failed').every(r=>r.error))
  assert.equal(readFileSync(path,'utf8'),'broken')
})

test('failure to persist a receipt rolls back the tool and grant, leaving the reminder in place',t=>{
  const {home,owner,links}=fixture(t)
  const args={confirm:true,ids:['codex']}
  enableReminders(home,owner,args)
  const before=links()
  const path=join(home,'test-client','config.toml')
  writeFileSync(path,'# user config\n')
  const {results}=enableContext(home,(op,input)=>{
    if(op==='rememberSetup')throw Error('simulate write failure')
    return owner(op,input)
  },args)
  assert.equal(results[0].status,'failed')
  assert.deepEqual(links(),before)
  assert.equal(readFileSync(path,'utf8'),'# user config\n')
})
