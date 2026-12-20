import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createStore } from '../lib/store.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coclon-store-test-'))
  const stores = []
  const open = () => {
    const db = createStore(dir)
    stores.push(db)
    return db
  }
  t.after(() => {
    for (const db of stores) db.close()
    rmSync(dir, { recursive:true, force:true })
  })
  return { db:open(), open, dir }
}
const invoke = (db, { id,revision }, action) => db.decide({ id, revision, action })
const memory = { kind:'memory', title:'会议纪要', body:'审批人需保留纸质凭据' }
const pending = { ...memory, status:'pending', source:'Codex' }
const refs = [{ path:'references/规范.md', content:'分别计算进口和出口的营业额。' }]
const skill = { kind:'skill', title:'数据核验', body:'# 核实报关金额', group:'工作', externalKey:'folder-1', files:refs }
const suggestion = target => ({
  targetId:target.id, targetRevision:target.revision, kind:target.kind, projectId:target.projectId,
  status:'pending', source:'Claude', body:'改用新的海关编码',
})
const conflict = { statusCode:409 }

test('empty vault, project names, three record kinds and persistence across reopen', t => {
  const { db,open } = fixture(t)
  assert.deepEqual(db.snapshot(), { projects:[{id:'global', name:'通用'}], items:[], activity:[] })
  const p = db.createProject({ name:' Studio ' })
  assert.equal(p.name, 'Studio')
  assert.throws(() => db.createProject({ name:'studio' }), conflict)
  assert.throws(() => db.save({ ...memory, projectId:'missing' }), { statusCode:404 })
  const saved = [memory, skill, { ...memory, kind:'judgment', title:'沟通偏好', when:'谈报价', except:'老客户续约', evidence:'上周改稿' }]
    .map(value => db.save({ ...value, projectId:p.id, secret:'not persisted' }))
  for (const item of saved) {
    assert.equal(item.status,'active')
    assert.equal(item.revision,1)
    assert.ok(Number.isSafeInteger(item.updatedAt))
    assert.equal(item.secret,undefined)
  }
  const snap = db.snapshot()
  assert.equal(snap.activity.length,3)
  assert.equal(snap.activity[0].itemId, saved[2].id)
  assert.equal(snap.activity[0].body,undefined)
  assert.equal(saved[0].group,'')
  db.close()
  db.close()
  assert.deepEqual(open().snapshot(),snap)
})

test('pending writes deduplicate within the same source, separate sources remain independent', t => {
  const { db,open } = fixture(t)
  const other = open()
  const proposal = db.save(pending)
  assert.deepEqual(other.save(pending), proposal)
  const another = other.save({ ...pending, source:'Hermes' })
  assert.notEqual(another.id,proposal.id)
  assert.equal(db.snapshot().activity.length,2)
  assert.deepEqual(db.recall({query:'审批人'}),[])
  const approved = invoke(db,proposal,'approve')
  assert.deepEqual(other.recall({ query:'审批人' }),[approved])
  assert.throws(() => invoke(other,proposal,'reject'), conflict)
  const again = invoke(other,approved,'undo')
  assert.equal(again.status,'pending')
  assert.equal(again.revision,3)
  assert.deepEqual(db.recall({query:'审批人'}),[])
  const rejected = invoke(db,again,'reject')
  assert.equal(invoke(db,rejected,'restore').status,'pending')
  assert.deepEqual(db.recall({query:'审批人'}),[])
})

test('two clients cannot overwrite a newer record, undo is monotonic across multiple edits', t => {
  const { db,open } = fixture(t)
  const second = open()
  const v1 = db.save(memory)
  const v2 = second.save({ id:v1.id, revision:v1.revision, title:'修订名称' })
  assert.throws(() => db.save({ ...v1, body:'并行覆盖' }),conflict)
  assert.throws(() => db.save({ id:v1.id, body:'无版本写入' }),conflict)
  assert.deepEqual(db.save(v2),v2)
  const v3 = db.save({ ...v2, body:'新版色彩标准' })
  assert.equal(second.recall({query:'纸质凭据'}).length,0)
  assert.equal(second.recall({query:'色彩标准'})[0].id,v3.id)
  const v4 = invoke(db,v3,'undo')
  assert.equal(v4.body,v2.body)
  assert.equal(v4.title,v2.title)
  const v5 = invoke(second,v4,'undo')
  assert.equal(v5.revision,5)
  assert.equal(v5.title,v1.title)
  assert.deepEqual(db.history(v1.id),[v4,v3,v2,v1])
  assert.throws(() => invoke(db,v5,'undo'),conflict)
  assert.throws(() => invoke(db,v1,'archive'),conflict)
  assert.deepEqual(db.snapshot().items,[v5])
})

test('targeted merge preserves omitted group, files and import identity, undo restores both sides', t => {
  const { db } = fixture(t)
  const projectId = db.createProject({name:'海运'}).id
  const active = db.save({ ...skill,projectId })
  const p = db.save(suggestion(active))
  assert.equal(db.save(suggestion(active)).id,p.id)
  assert.equal(db.recall({query:'海关编码',projectId}).length,0)
  assert.equal(db.recall({query:'营业额',projectId})[0].id,active.id)
  const next = invoke(db,p,'approve')
  assert.equal(next.id,active.id)
  assert.equal(next.revision,2)
  assert.equal(next.group,active.group)
  assert.equal(next.externalKey,active.externalKey)
  assert.deepEqual(next.files,refs)
  assert.equal(next.body,p.body)
  assert.deepEqual(db.recall({query:'海关编码',projectId}),[next])
  const after = invoke(db,next,'undo')
  assert.equal(after.body,active.body)
  const restored = db.snapshot().items.find(x => x.id === p.id)
  assert.equal(restored.status,'pending')
  assert.equal(restored.targetRevision,after.revision)
  const applied = invoke(db,restored,'approve')
  assert.equal(applied.body,p.body)
  const archived = db.snapshot().items.find(x => x.id === p.id)
  assert.equal(invoke(db,archived,'undo').status,'pending')
  assert.equal(db.snapshot().items.find(x => x.id === active.id).body,active.body)
})

test('same-scope review, stale approvals and stale paired undo are rejected atomically', t => {
  const { db,open } = fixture(t)
  const other = open()
  const original = db.save(skill)
  assert.throws(() => db.save({ ...suggestion(original), kind:'memory' }),conflict)
  const projectId = db.createProject({name:'另一项目'}).id
  assert.throws(() => db.save({ ...suggestion(original), projectId }),conflict)
  const first = db.save(suggestion(original))
  const rival = other.save({ ...suggestion(original), body:'另一个建议' })
  const merged = invoke(db,first,'approve')
  const archived = db.snapshot().items.find(x => x.id === first.id)
  const changed = other.save({ ...merged, title:'已重新命名' })
  const before = db.snapshot()
  assert.throws(() => invoke(db,rival,'approve'),conflict)
  assert.throws(() => invoke(db,archived,'undo'),conflict)
  assert.throws(() => invoke(db,merged,'undo'),conflict)
  assert.deepEqual(db.snapshot(),before)
  assert.deepEqual(db.history(changed.id),[merged,original])
})

test('archive disables recall and permanent deletion cascades through history and activity', t => {
  const { db } = fixture(t)
  const first = db.save(memory)
  assert.throws(() => invoke(db,first,'delete'),conflict)
  const archived = invoke(db,first,'archive')
  assert.deepEqual(db.recall({query:'会议'}),[])
  const restored = invoke(db,archived,'restore')
  assert.deepEqual(db.recall({query:'会议'}),[restored])
  const old = invoke(db,restored,'archive')
  assert.deepEqual(invoke(db,old,'delete'),{ id:first.id, deleted:true })
  assert.deepEqual(db.snapshot().items,[])
  assert.deepEqual(db.history(first.id),[])
  assert.deepEqual(db.snapshot().activity,[])
})

test('recall ranks applicability, isolates projects, ignores scripts and skips irrelevant material', t => {
  const { db } = fixture(t)
  const a = db.createProject({name:'甲'}).id
  const b = db.createProject({name:'乙'}).id
  const preferred = db.save({ ...skill, projectId:a, when:'项目报价前，核实历史成交价', files:[...refs,{path:'scripts/run.py',content:'航天飞机'}] })
  db.save({ ...memory, projectId:a, body:'历史成交价'.repeat(20) })
  db.save({ ...memory, projectId:b, title:'项目报价前，核实历史成交价' })
  db.save({ ...pending, projectId:a, title:'历史成交价' })
  const instruction = db.save({ kind:'judgment', title:'客户措辞', body:'请直说结论', when:'项目报价前' })
  assert.equal(db.recall({ projectId:a,query:'项目报价前如何核实历史成交价？',agent:'Hermes',limit:1 })[0].id,preferred.id)
  assert.deepEqual(db.recall({ projectId:a,query:'项目报价',kinds:['judgment'] }),[instruction])
  assert.deepEqual(db.recall({ projectId:a,query:'航天飞机' }),[])
  assert.deepEqual(db.recall({ projectId:a,query:'我需要一份红酒品鉴方案' }),[])
  assert.deepEqual(db.recall({ projectId:b,query:'海关报关金额' }),[])
  assert.deepEqual(db.recall({ projectId:'global',query:'营业额' }),[])
  assert.deepEqual(db.recall({ projectId:a,query:'' }),[])
  assert.throws(() => db.recall({query:'项目报价',kinds:['all']}))
})

test('English words, camel case, Unicode and parameterized queries', t => {
  const { db } = fixture(t)
  const v = db.save({ ...skill,title:'PaymentReview',body:'Evaluate payment disputes' })
  assert.deepEqual(db.recall({query:'ＰＡＹＭＥＮＴ review'}),[v])
  assert.deepEqual(db.recall({query:'dispute'}),[v])
  assert.deepEqual(db.recall({query:"' OR 1=1 --"}),[])
})

test('validate textual files, byte budget and prevent changes to archived or pending status via save', t => {
  const { db } = fixture(t)
  for (const path of ['..','../p','/var/tmp','a\\b','C:/root','NUL.txt','x/./y','x//y','.git/config','skill.md']) {
    assert.throws(() => db.save({ ...skill,files:[{path,content:'demo'}] }),{ statusCode:400 })
  }
  for (const paths of [['x','X'],['d/test','d']]) {
    assert.throws(() => db.save({ ...skill,files:paths.map(path=>({path,content:'demo'})) }))
  }
  assert.throws(() => db.save({ ...skill,files:[{path:'data.md',content:'中'.repeat(700000)}] }),{ statusCode:413 })
  const val = db.save(pending)
  assert.throws(() => db.save({ ...val,status:'active' }),conflict)
  const rejected = invoke(db,val,'reject')
  assert.throws(() => db.save({ ...rejected,status:'active' }),conflict)
})

test('agent binding and tool arguments cannot select another scope or a write mode', t => {
  const { db } = fixture(t)
  const projectId = db.createProject({ name:'广告' }).id
  const params = { projectId, agent:'Codex' }
  for (const input of [{}, {agent:'Codex'}, {projectId}, { ...params, projectId:'global' },
    { ...params, projectId:'unknown' }, { ...params, agent:' ' }, { ...params, agent:'A\nB' },
    { ...params, agent:'A'.repeat(101) }]) {
    assert.throws(() => db.bindAgent(input))
  }
  const client = db.bindAgent(params)
  params.projectId = 'global'
  params.agent = 'New'
  const before = db.snapshot()
  const bad = { statusCode:400 }
  for (const key of ['projectId','agent','source','id','status','externalKey','revision','action']) {
    assert.throws(() => client.propose({ ...memory, [key]:'override' }),bad)
  }
  for (const extra of [{ targetRevision:1 }, { targetId:'x' }, { targetId:'',targetRevision:1 },
    { title:null }, { when:null }, { body:undefined }, { files:[{ ...refs[0], secret:1 }] }]) {
    assert.throws(() => client.propose({ ...memory, ...extra }),bad)
  }
  assert.throws(() => client.recall({ query:'会议', projectId:'global' }),bad)
  assert.throws(() => client.listSkills({ includePending:true }),bad)
  assert.throws(() => client.readSkill({ id:'test', evidence:true }),bad)
  assert.deepEqual(db.snapshot(), before)
  const proposal = client.propose(memory)
  assert.deepEqual(proposal, {id:proposal.id, revision:1, status:'pending'})
  assert.deepEqual(client.propose(memory),proposal)
  const [value] = db.snapshot().items
  assert.equal(value.source,'Codex')
  assert.equal(value.projectId,projectId)
  const edited = db.save({ ...value, evidence:'本人核对补充' })
  const retry = client.propose({ ...memory, evidence:edited.evidence })
  assert.notEqual(retry.id, edited.id)
  assert.equal(retry.revision, 1)
  assert.deepEqual(client.propose({ ...memory, evidence:edited.evidence }),retry)
})

test('agent skill metadata and text are projected explicitly, including global, excluding private fields', t => {
  const { db } = fixture(t)
  const projectId = db.createProject({ name:'展会' }).id
  const global = db.save(skill)
  const visible = db.save({ ...skill, projectId, when:'安排展位', except:'小件',
    source:'private-source', evidence:'private-evidence' })
  const wrong = db.save({ ...skill, projectId:db.createProject({ name:'另一展会' }).id })
  const queued = db.save({ ...skill, projectId, status:'pending' })
  const archived = invoke(db,db.save({ ...skill, projectId, title:'旧版' }),'archive')
  const otherKind = db.save({ ...memory, projectId })
  const client = db.bindAgent({ projectId, agent:'Claude' })
  const common = { id:visible.id, projectId, revision:1 }
  const info = { ...common, kind:skill.kind, title:skill.title, group:skill.group, when:visible.when, except:visible.except }
  const summaries = client.listSkills({})
  assert.deepEqual(summaries.map(row => row.id),[visible.id, global.id])
  assert.deepEqual(summaries[0],{ ...info, files:['SKILL.md',refs[0].path] })
  assert.deepEqual(client.recall({ query:'安排展位' }),[{ ...info, body:skill.body }])
  assert.deepEqual(client.readSkill({ id:visible.id }),{ ...common, path:'SKILL.md', content:skill.body })
  assert.deepEqual(client.readSkill({ id:visible.id, path:refs[0].path }),{ ...common, ...refs[0] })
  assert.equal(client.readSkill({ id:global.id, path:'SKILL.md' }).content,skill.body)
  const notFound = { statusCode:404, message:'找不到技能或文件' }
  for (const id of [wrong.id, queued.id, archived.id, otherKind.id, 'missing']) {
    assert.throws(() => client.readSkill({ id }),notFound)
  }
  assert.throws(() => client.readSkill({ id:visible.id,path:'../store.sqlite' }),notFound)
  assert.throws(() => client.readSkill({ id:visible.id,path:'references/../SKILL.md' }),notFound)
  for (const target of [wrong, global, queued, archived, otherKind, { id:'missing', revision:1 }, { ...visible, revision:2 }]) {
    assert.throws(() => client.propose({ kind:'skill',body:'新流程',targetId:target.id,targetRevision:target.revision }),conflict)
  }
})

test('older indexes are rebuilt without mixing private matches into agent results or changing history', t => {
  const { db,open,dir } = fixture(t)
  const projectId = db.createProject({ name:'迁移' }).id
  const first = db.save({ ...memory, projectId })
  const revised = db.save({ ...first, evidence:'独角鲸' })
  db.save({ ...pending, projectId, evidence:'独角鲸' })
  const snapshot = db.snapshot()
  db.close()
  // Recreate the original schema and its evidence-inclusive weights.
  const legacy = new DatabaseSync(join(dir, 'store.sqlite'))
  try {
    legacy.exec('ALTER TABLE postings DROP COLUMN agent_weight')
  } finally {
    legacy.close()
  }
  const owner = open()
  const client = owner.bindAgent({ projectId, agent:'Hermes' })
  assert.deepEqual(owner.snapshot(),snapshot)
  assert.deepEqual(owner.history(first.id),[first])
  assert.deepEqual(owner.recall({ query:'独角鲸', projectId }),[revised])
  assert.deepEqual(client.recall({ query:'独角鲸' }),[])
  assert.equal(client.recall({ query:'审批人' })[0].id,first.id)
  const fresh = owner.save({ ...revised, evidence:'白头鹰' })
  assert.deepEqual(client.recall({ query:'白头鹰' }),[])
  assert.deepEqual(owner.recall({ query:'白头鹰', projectId }),[fresh])
})

test('targeted proposals cannot use duplicate IDs to guess private evidence, and preserve it on approval', t => {
  const { db,open } = fixture(t)
  const projectId = db.createProject({ name:'剪辑' }).id
  const original = db.save({ ...memory, projectId, evidence:'纸飞机' })
  const client = open().bindAgent({ projectId, agent:'Claude' })
  const update = { kind:original.kind, body:'采用第二版音频', targetId:original.id, targetRevision:original.revision }
  const p = client.propose(update)
  assert.notEqual(client.propose({ ...update, evidence:original.evidence }).id,p.id)
  assert.deepEqual(client.recall({ query:'音频' }),[])
  const approved = invoke(db,p,'approve')
  assert.equal(approved.evidence,original.evidence)
  assert.equal(client.recall({ query:'音频' })[0].id,original.id)
  assert.deepEqual(client.recall({ query:'纸飞机' }),[])
  assert.throws(() => client.propose(update),conflict)
  invoke(db,approved,'undo')
  assert.deepEqual(client.recall({ query:'音频' }),[])
})

test('owner review defaults to the first project, scopes activity before limiting and reflects paired undo', t => {
  const { db } = fixture(t)
  assert.equal(db.review().projectId,'global')
  const projectId = db.createProject({ name:'甲方' }).id
  const other = db.createProject({ name:'乙方' }).id
  const original = db.save({ ...memory, projectId })
  for (let i = 0; i < 201; i++) db.save({ ...pending, projectId:other, title:'建议' + i })
  assert.throws(() => db.review('missing'),{ statusCode:404 })
  const first = db.review()
  assert.equal(first.projectId,projectId)
  assert.deepEqual(first.projects,db.snapshot().projects)
  assert.deepEqual(first.items,[{ ...original, canUndo:false }])
  assert.deepEqual(first.activity.map(event => event.itemId),[original.id])
  assert.equal(db.review(other).activity.length,200)
  assert.deepEqual(db.review('global').items,[])
  const pendingChange = db.save(suggestion(original))
  const merged = invoke(db,pendingChange,'approve')
  const pair = db.review(projectId).items
  assert.equal(pair.length,2)
  for (const row of pair) {
    assert.equal(row.canUndo,true)
    assert.equal(row.pairedId,row.id === original.id ? pendingChange.id : original.id)
  }
  const edited = db.save({ ...merged, body:'后续版本' })
  const after = db.review().items.find(row => row.id === pendingChange.id)
  assert.equal(after.canUndo,false)
  assert.throws(() => invoke(db,after,'restore'),conflict)
  invoke(db,edited,'undo')
  assert.equal(db.review().items.find(row => row.id === pendingChange.id).canUndo,true)
})

