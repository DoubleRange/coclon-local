import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,symlinkSync,linkSync} from 'node:fs'
import {createLibrary} from '../lib/library.mjs'

const text='---\r\nname: visual-check\r\ndescription: Review one UI.\r\n---\r\n确认主流程和界面反馈。\r\n'
function fixture(t){
  const old=process.env.COCLON_ISOLATED
  process.env.COCLON_ISOLATED='1'
  const home=mkdtempSync(join(tmpdir(),'coclon-skills-'))
  const lib=createLibrary(home)
  t.after(()=>{
    lib.close()
    if(old===undefined)delete process.env.COCLON_ISOLATED
    else process.env.COCLON_ISOLATED=old
    rmSync(home,{recursive:true,force:true,maxRetries:4})
  })
  const put=(dir,body=text)=>{
    const parent=join(home,dir)
    mkdirSync(parent,{recursive:true})
    const file=join(parent,'SKILL.md')
    writeFileSync(file,body)
    return file
  }
  const owner=lib.owner
  const scan=(args={})=>owner('discoverSkills',args)
  const accept=(row,args={})=>owner('importSkill',{id:row.id,stamp:row.stamp,confirm:true,title:row.name,body:text,...args})
  return {lib,owner,home,put,scan,accept}
}

test('all five clients, shared directories and permitted workspaces use metadata only',t=>{
  const {home,put,owner,scan}=fixture(t)
  for(const path of ['test-client','test-claude','test-cursor/.cursor','test-dsh','test-user/.agents'])
    put(path+'/skills/alpha')
  put('test-hermes/skills/research/beta')
  put('project/.claude/skills/paper')
  put('project/nested/.claude/skills/ignore')
  put('test-client/skills/.system/ignore')
  put('test-client/skills/alpha/references/ignore')
  put('test-client/skills/empty','')
  put('test-client/skills/large',Buffer.alloc(2097153))
  const external=put('elsewhere/private')
  symlinkSync(join(home,'elsewhere'),join(home,'test-client/skills/linked'),'junction')
  const hard=join(home,'test-client/skills/hardlink')
  mkdirSync(hard)
  linkSync(external,join(hard,'SKILL.md'))
  const initial=scan()
  assert.equal(initial.skills.length,6)
  assert.equal(new Set(initial.skills.map(s=>s.source)).size,6)
  assert.ok(!JSON.stringify(initial).includes('visual-check'))
  const conn=owner('connect',{name:'tester',folder:join(home,'project'),canPropose:true})
  assert.equal(scan().skills.length,7)
  owner('revoke',{id:conn.id})
  assert.equal(scan().skills.length,6)
  assert.equal(owner('list',{}).count,0)
})

test('one privacy-preserving notice per group, quiet mode, opt-out and manual viewing',t=>{
  const {put,owner,scan}=fixture(t)
  put('test-client/skills/a')
  put('test-claude/skills/b')
  const check=()=>scan({notify:true})
  owner('settings',{alerts:false})
  assert.deepEqual(check(),{count:0})
  owner('settings',{alerts:true,skillDiscovery:false})
  assert.deepEqual(scan().skills,[])
  owner('settings',{skillDiscovery:true,pausedUntil:Date.now()+60000})
  assert.deepEqual(check(),{count:0})
  owner('settings',{pausedUntil:0})
  assert.deepEqual(check(),{count:2})
  assert.deepEqual(check(),{count:0})
  assert.equal(scan({viewed:true}).skills.length,2)
  assert.equal(owner('list',{status:'pending'}).count,0)
})

test('unconfirmed skill, changed file and forged body cannot be imported or read',t=>{
  const {lib,put,owner,scan,accept}=fixture(t)
  const file=put('test-client/skills/alpha')
  const row=scan().skills[0]
  const reader=lib.bind(owner('connect',{name:'B',canRead:true,canPropose:true}).token)
  assert.throws(()=>accept(row,{confirm:false}))
  assert.throws(()=>accept(row,{body:'different'}))
  assert.deepEqual(reader.listSkills(),[])
  assert.throws(()=>reader.readSkill({id:row.id}))
  assert.equal(reader.importSkill,undefined)
  writeFileSync(file,text+'changed')
  assert.throws(()=>accept(row))
  assert.equal(owner('list',{}).count,0)
  const changed=scan().skills[0]
  owner('settings',{skillDiscovery:false})
  assert.throws(()=>accept(changed,{body:text+'changed'}))
})

test('confirmed local copy stays private, updates require a new review and duplicate bodies are skipped',t=>{
  const {lib,put,owner,scan,accept}=fixture(t)
  const file=put('test-client/skills/alpha')
  const reader=lib.bind(owner('connect',{name:'Reader',canRead:true}).token)
  const row=scan().skills[0]
  const saved=accept(row,{scope:'agents'})
  const v=owner('detail',saved)
  assert.equal(v.body,text)
  assert.equal(v.scope,'private')
  assert.equal(v.subtype,'package')
  assert.deepEqual(reader.listSkills(),[])
  assert.throws(()=>reader.readSkill(saved))
  assert.equal(scan().skills.length,0)
  assert.throws(()=>accept(row))
  put('test-dsh/skills/copy')
  assert.equal(accept(scan().skills[0]).duplicate,true)
  assert.equal(owner('list',{}).count,1)
  const shared=owner('save',{id:v.id,revision:v.revision,scope:'agents'})
  assert.equal(reader.readSkill({id:shared.id}).content,text)
  writeFileSync(file,text+'v2')
  const changed=scan().skills[0]
  assert.ok(changed.updated)
  const next=accept(changed,{body:text+'v2'})
  assert.notEqual(next.id,saved.id)
  assert.equal(reader.readSkill({id:saved.id}).content,text)
  assert.throws(()=>reader.readSkill({id:next.id}))
  assert.deepEqual(scan().skills,[])
})
