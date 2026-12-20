import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openClient, startSession } from '../lib/local-client.mjs'
import { createStore } from '../lib/store.mjs'

const bin = fileURLToPath(new URL('../bin/mcp.mjs', import.meta.url))
const secret = 'privatecanary'
const proposal = { kind:'memory', title:'短片素材', body:'先核对剪辑版本', evidence:secret }
const decide = (db, { id,revision }, action) => db.decide({ id,revision,action })

// Each simulated client talks only to its own stdio server. Only the owner
// connection can review evidence and apply or undo a proposal.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coclon mcp 测试-'))
  const options = { cwd:dir, windowsHide:true, env:{} }
  const db = createStore(dir)
  const project = db.createProject({ name:'春日短片' }).id
  const other = db.createProject({ name:'独立项目' }).id
  const clients = []
  t.after(async () => {
    try {
      const results = await Promise.allSettled(clients.map(client => client.close()))
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason
        assert.ok(!result.value.includes(secret))
      }
    } finally {
      db.close()
      rmSync(dir, { recursive:true, force:true, maxRetries:3 })
    }
  })

  async function connect(agent, projectId = project) {
    const client = await openClient({ home:dir,projectId,agent })
    clients.push(client)
    async function tool(name, args) {
      const value = await client.call(name, args)
      assert.ok(!JSON.stringify(value).includes(secret), 'MCP disclosed private data')
      return value
    }
    async function denied(name, args) {
      await assert.rejects(client.call(name, args), error =>
        error.code === 'MCP_TOOL_ERROR' && !error.message.includes(secret))
    }
    return { tool,denied }
  }
  return { db,dir,options,project,other,connect,clients }
}

test('CLI requires an existing store, an explicit non-global project and an agent', t => {
  const { dir,options,project } = fixture(t)
  const missing = join(dir, 'missing')
  for (const args of [
    ['--project',project,'--agent','A'],
    ['--home',dir,'--project',project],
    ['--home',dir,'--agent','A'],
    ['--home',dir,'--project','global','--agent','A'],
    ['--home',dir,'--project','unknown','--agent','A'],
    ['--home',missing,'--project',project,'--agent','A'],
  ]) {
    const out = spawnSync(process.execPath, [bin,...args], { ...options, input:'', encoding:'utf8', timeout:5000 })
    assert.ifError(out.error)
    assert.ok(out.status > 0, args.join(' '))
    assert.equal(out.stdout, '')
  }
  assert.ok(!existsSync(missing))
})

test('stdio recovers from malformed input and ignores calls without a handshake or request id', async t => {
  const { db,dir,project,clients } = fixture(t)
  const client = startSession({ home:dir,projectId:project,agent:'A' })
  clients.push(client)
  await assert.rejects(client.call('coclon_propose', proposal), { code:-32002 })
  await client.initialize()
  const { result } = await client.request('tools/list')
  assert.deepEqual(result.tools.map(tool => tool.name).sort(),
    ['coclon_list_skills','coclon_propose','coclon_read_skill','coclon_recall'])
  client.send('{"broken":"' + secret)
  const malformed = await client.receive(null)
  assert.equal(malformed.error.code, -32700)
  assert.ok(!JSON.stringify(malformed).includes(secret))
  client.send({ jsonrpc:'2.0', id:'oversize', method:'ping', params:{ text:'x'.repeat(8 * 1024 * 1024) } })
  assert.equal((await client.receive(null)).error.code, -32600)
  client.send({ jsonrpc:'2.0', method:'tools/call', params:{ name:'coclon_propose', arguments:proposal } })
  assert.deepEqual((await client.request('ping')).result, {})
  await assert.rejects(client.call('coclon_approve', proposal), { code:-32602 })
  assert.deepEqual(db.snapshot().items, [])
})

test('recall marks a long preview without splitting a Unicode character or changing SKILL.md', async t => {
  const { db,connect } = fixture(t)
  const client = await connect('A')
  const prefix = 'x'.repeat(8191)
  const body = prefix + '🌅 日出镜头\n' + 'abc '.repeat(20000)
  const pending = await client.tool('coclon_propose', { kind:'skill', title:'分镜校对', body })
  decide(db, pending, 'approve')
  const { items } = await client.tool('coclon_recall', { query:'分镜校对' })
  assert.equal(items[0].bodyTruncated, true)
  assert.equal(items[0].body, prefix)
  const file = await client.tool('coclon_read_skill', { id:items[0].id })
  assert.equal(file.path, 'SKILL.md')
  assert.equal(file.content, body)
})

test('two live Agents hand off two independent choices only after approval, scoped to one project', async t => {
  const { db,connect,project,other } = fixture(t)
  const a = await connect('Agent A')
  const b = await connect('Agent B')
  const outsider = await connect('Agent C', other)
  const evidence = '第二版的声音好，保留第一版的画面。' + secret
  const choice = { kind:'judgment', when:'短片剪辑', evidence }
  const voice = { ...choice, title:'声音', body:'采用第二版配音' }
  const sound = await a.tool('coclon_propose', voice)
  assert.equal(sound.status, 'pending')
  assert.deepEqual(await a.tool('coclon_propose', voice), sound)
  const picture = await a.tool('coclon_propose', { ...choice, title:'画面', body:'保留第一版镜头' })
  const { items } = db.snapshot()
  assert.equal(items.length, 2)
  assert.ok(items.every(x => x.evidence === evidence && x.projectId === project && x.source === 'Agent A'))

  const recall = async (client, query = '短片剪辑') =>
    (await client.tool('coclon_recall', { query, kinds:['judgment'] })).items
  assert.deepEqual(await recall(b), [])
  const active = decide(db, sound, 'approve')
  assert.deepEqual((await recall(b)).map(x => x.body), [voice.body])
  const scene = decide(db, picture, 'approve')
  const both = await recall(b)
  assert.deepEqual(both.map(x => x.body).sort(), [voice.body,scene.body].sort())
  assert.deepEqual(await recall(b, secret), [])
  assert.deepEqual(await recall(outsider), [])
  decide(db, scene, 'undo')
  assert.deepEqual((await recall(b)).map(x => x.id), [active.id])

  const revision = { kind:'judgment', targetId:active.id, targetRevision:active.revision, body:'改用第三版配音' }
  const edit = await b.tool('coclon_propose', revision)
  assert.equal((await recall(a))[0].body, voice.body)
  const updated = decide(db, edit, 'approve')
  assert.equal((await recall(a))[0].body, revision.body)
  await a.denied('coclon_propose', revision)
  decide(db, updated, 'undo')
  assert.equal((await recall(b))[0].body, voice.body)
})

test('only active project and global skill text is visible, never private fields or disk files', async t => {
  const { db,dir,connect,project,other } = fixture(t)
  const client = await connect('A')
  const file = { path:'refs/核对.md', content:'响度标准\n在导出前复核。' }
  const base = { kind:'skill', title:'配音检查', body:'# 工作步骤', files:[file],
    evidence:secret, externalKey:secret, source:secret }
  const global = db.save(base)
  const skill = db.save({ ...base, projectId:project })
  const pending = db.save({ ...base, projectId:project, status:'pending' })
  const hidden = db.save({ ...base, projectId:other })
  const list = async () => (await client.tool('coclon_list_skills')).skills
  const skills = await list()
  assert.deepEqual(skills.map(x => x.id).sort(), [global.id,skill.id].sort())
  assert.ok(skills.every(x => x.files.includes(file.path) && !('body' in x)))
  assert.equal((await client.tool('coclon_read_skill', { id:global.id })).content, base.body)
  const ref = await client.tool('coclon_read_skill', { id:skill.id, path:file.path })
  assert.equal(ref.content, file.content)
  const hits = await client.tool('coclon_recall', { query:'响度标准' })
  assert.equal(hits.items.length, 2)
  assert.ok(hits.items.every(x => !('files' in x)))

  writeFileSync(join(dir, 'local.md'), secret)
  for (const path of ['local.md','refs/../local.md','/local.md']) {
    await client.denied('coclon_read_skill', { id:skill.id,path })
  }
  decide(db, skill, 'archive')
  assert.deepEqual((await list()).map(x => x.id), [global.id])
  for (const { id } of [skill,pending,hidden]) await client.denied('coclon_read_skill', { id })
})

test('tool inputs cannot override the binding, bypass review, or target global or foreign records', async t => {
  const { db,connect,other } = fixture(t)
  const client = await connect('A')
  const global = db.save(proposal)
  const hidden = db.save({ ...proposal, projectId:other })
  const before = db.snapshot()
  for (const extra of [
    { projectId:other }, { id:global.id }, { revision:1 }, { status:'active' }, { source:'owner' },
    { externalKey:secret }, { targetId:global.id, targetRevision:global.revision },
    { targetId:hidden.id, targetRevision:hidden.revision },
    { kind:'skill', files:[{ path:'ref.md', content:'data', source:secret }] },
  ]) await client.denied('coclon_propose', { ...proposal,...extra })
  await client.denied('coclon_recall', { query:'短片', projectId:other })
  await client.denied('coclon_list_skills', { projectId:other })
  assert.deepEqual(db.snapshot(), before)
})
