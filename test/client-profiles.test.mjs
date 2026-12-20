import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,rmSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {details,installClient,detachClient,target} from '../lib/clients.mjs'
import {configuration} from '../lib/connection-config.mjs'
import {rewrite} from '../lib/client-setup.mjs'

test('Hermes selects an existing profile, pins the reviewed location and removes the correct grant after a switch',t=>{
  const root=mkdtempSync(join(tmpdir(),'coclon-profile-'))
  const env=process.env
  process.env={...env,HERMES_HOME:root,COCLON_ISOLATED:'0',HERMES_IGNORE_USER_CONFIG:'0',HERMES_CONFIG_BACKEND:'file'}
  t.after(()=>{process.env=env;rmSync(root,{recursive:true,force:true})})
  const profile=join(root,'profiles','video'),active=join(root,'active_profile')
  const yaml=join(profile,'config.yaml')
  assert.equal(target(root,'hermes').root,root)
  writeFileSync(active,'\uFEFFvideo\n')
  assert.throws(()=>target(root,'hermes'))
  mkdirSync(profile,{recursive:true})
  assert.throws(()=>target(root,'hermes'))
  writeFileSync(yaml,'# existing\n')
  const grant={id:'12345678-abcd',token:'a'.repeat(64)}
  const config={...configuration(root,grant,'hermes'),...details(root,'hermes',grant)}
  assert.equal(config.root,profile)
  writeFileSync(active,'default')
  assert.throws(()=>installClient(root,config))
  assert.equal(readFileSync(yaml,'utf8'),'# existing\n')
  writeFileSync(active,'video')
  const receipt=installClient(root,config)
  assert.match(readFileSync(yaml,'utf8'),/COCLON_CONNECTION_TOKEN/)
  assert.ok(!JSON.stringify(receipt).includes(grant.token))
  writeFileSync(active,'default')
  detachClient(root,receipt)
  assert.equal(readFileSync(yaml,'utf8'),'# existing\n')
  assert.ok(!existsSync(join(root,'config.yaml')))
  writeFileSync(active,'../bad')
  assert.throws(()=>target(root,'hermes'))
  process.env.HERMES_HOME=profile
  assert.equal(target(root,'hermes').root,profile)
  mkdirSync(join(root,'profiles','.deleted'))
  writeFileSync(join(root,'profiles','.deleted','video'),'')
  assert.throws(()=>target(root,'hermes'))
  process.env.HERMES_HOME=root
  writeFileSync(active,'default')
  process.env.HERMES_CONFIG_BACKEND='remote'
  assert.throws(()=>target(root,'hermes'))
  process.env.HERMES_CONFIG_BACKEND='file'
  process.env.HERMES_IGNORE_USER_CONFIG='1'
  assert.throws(()=>target(root,'hermes'))
})

test('reject an oversized merged file before it becomes impossible to detach',t=>{
  const root=mkdtempSync(join(tmpdir(),'coclon-max-size-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=join(root,'cordis.patch.yml')
  writeFileSync(path,'[]')
  assert.throws(()=>rewrite(path,'[]','文'.repeat(1500000)),/4 MiB/)
  assert.equal(readFileSync(path,'utf8'),'[]')
})
