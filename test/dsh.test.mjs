import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import YAML from '../vendor/yaml/index.cjs'
import { configuration } from '../lib/connection-config.mjs'
import { createLibrary } from '../lib/library.mjs'
import { installDsh, detachDsh } from '../lib/dsh.mjs'
import { apply } from '../integrations/dsh/observer.mjs'

function setup(t) {
  const temp = mkdtempSync(join(tmpdir(), 'coclon-dsh-'))
  const home = join(temp, '资料库')
  const root = join(temp, '深度求索')
  const folder = join(temp, '活动目录')
  const path = join(root,'cordis.patch.yml')
  mkdirSync(root)
  mkdirSync(folder)
  const lib = createLibrary(home)
  t.after(() => {
    lib.close()
    rmSync(temp, {recursive:true, force:true, maxRetries:5})
  })
  const {owner} = lib
  const projectId = owner('state').projects[0].id
  const connect = (auto = true) => {
    const grant = owner('connect', {projectId, name:'测试', canRead:true, canPropose:auto, folder:auto ? folder : ''})
    const config = {...configuration(home, grant), folder:grant.folder, hookToken:grant.hookToken}
    return { config, grant }
  }
  const read = () => readFileSync(path,'utf8')
  return {home, root, folder, path, connect, owner, read}
}

test('DSH preserves unrelated Cordis entries, comments, JS tags, BOM, flow and block syntax', t => {
  const { root, path, connect, read } = setup(t)
  const {config, grant} = connect()
  for (const existing of [
    '\uFEFF# 原有配置\r\n- id: llm\r\n  config:\r\n    base: !!js process.env.LLM_HOST\r\n',
    '[]\n',
    '  - id: other # user\n    disabled: true\n',
    '---\n- id: first\n...\n',
    '[{id: setting, disabled: true}]\n',
    '- id: setting\n  disabled: true',
  ]) {
    writeFileSync(path,existing)
    const receipt = installDsh(root,config)
    const text = read()
    assert.ok(text.includes(config.name) && text.includes('observer.mjs'))
    for (const token of [grant.token, grant.hookToken]) {
      assert.ok(!text.includes(token) && !JSON.stringify(receipt).includes(token))
    }
    const append = '\n# retained'
    writeFileSync(path, text + append)
    detachDsh(root, receipt)
    assert.equal(read(), existing + append)
    assert.deepEqual(readdirSync(root), ['cordis.patch.yml'])
  }
})

test('DSH coexists with another connector and leaves read-only links without event listeners', t => {
  const {root,connect,read} = setup(t)
  const first = connect()
  const second = connect(false)
  const receipt = installDsh(root,first.config)
  const readReceipt = installDsh(root,second.config)
  detachDsh(root,receipt)
  const remaining = YAML.parse(read())
  assert.equal(remaining.length,1)
  assert.equal(remaining[0].insert.length,1)
  assert.equal(remaining[0].insert[0].config.serverName,second.config.name)
  detachDsh(root,readReceipt)
  assert.deepEqual(YAML.parse(read()),[])
})

test('DSH refuses malformed, ambiguous or manually edited entries and retains unrelated files', t => {
  const {root,path,connect,read} = setup(t)
  const {config} = connect()
  for (const original of ['not: a sequence\n','{{','- id: a\n  id: a\n','- insert:\n  - id: '+config.name+'\n']) {
    writeFileSync(path,original)
    assert.throws(()=>installDsh(root,config))
    assert.equal(read(),original)
    assert.deepEqual(readdirSync(root),['cordis.patch.yml'])
  }
  writeFileSync(path,'[]')
  const receipt = installDsh(root,config)
  const changed = read().replace('"transport":"stdio"', '"transport": "stdio"')
  writeFileSync(path,changed)
  assert.throws(()=>detachDsh(root,receipt))
  assert.equal(read(),changed)
  assert.throws(()=>installDsh(root,config))
})

test('DSH captures only plain live local user input and never blocks the next agent step', async t => {
  const {root,path,folder,owner,connect,read} = setup(t)
  const {config} = connect()
  const receipt = installDsh(root,config)
  const events = {}
  let cwd = folder
  let host
  const ctx = {
    workingDirectory: { get:()=>cwd, host:()=>host },
    on: (event, handler) => { events[event] = handler },
  }
  const entry = YAML.parse(read())[0].insert[1]
  apply(ctx,entry.config)
  const agent = {session:{header:{id:'test'}}}
  const content = [{type:'text',text:'以后剪辑短片时，我偏好自然的现场声。'}]
  const user = {role:'user', source:{kind:'user'}, content}
  const send = async messages => {
    let calls = 0
    const queued = events['agent/pre-step']({agent,messages}, async () => ++calls)
    assert.equal(calls,1,'Agent continues immediately, before background I/O')
    const result=await queued
    assert.equal(result,1)
    assert.equal(calls,1)
    await events['agent/turn-stopping']({agent})
  }
  await send([{...user,role:'assistant'}, {...user,source:{kind:'tool'}}, {...user,content:[...content,{type:'file'}]}])
  cwd = root
  await send([user])
  host = {id:'remote'}
  cwd = folder
  await send([user])
  assert.ok(!owner('state').links[0].lastHook)
  host = undefined
  await send([user])
  for(let i=0;i<120 && !owner('list',{status:'pending'}).count;i++)await new Promise(r=>setTimeout(r,25))
  assert.equal(owner('list',{status:'pending'}).count,1)
  detachDsh(root,receipt)
  assert.ok(!existsSync(path))
  assert.ok(!existsSync(entry.config.key))
  await send([user])
})
