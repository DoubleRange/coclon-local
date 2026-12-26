import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createLibrary} from '../lib/library.mjs'

const draft={kind:'memory',title:'设计笔记',body:'# 设计\r\n\r\n交互尽量简洁。'}
const note='备注不能变成引用'
const proof='第一段保留原话。\r\n\r\n第二段保留上下文。'
const texts=record=>record.sources.map(row=>row.text)
function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'coclon-sources-'))
  let lib=createLibrary(dir)
  t.after(()=>{lib.close();rmSync(dir,{recursive:true,force:true,maxRetries:3})})
  const owner=(...args)=>lib.owner(...args)
  const projectId=owner('state').projects[0].id
  const grant=owner('connect',{name:'示例工具',projectId,canPropose:true,canRead:true})
  const agent=lib.bind(grant.token)
  const create=extra=>owner('save',{...draft,projectId,scope:'project',...extra})
  const edit=(row,extra)=>owner('save',{id:row.id,revision:row.revision,scope:'project',...extra})
  const propose=(row,extra)=>agent.propose({...draft,body:'修订草稿。',evidence:proof,
    targetId:row.id,targetRevision:row.revision,...extra})
  const decide=(row,action='approve',changes)=>owner('decide',{id:row.id,revision:row.revision,scope:'project',action,changes})
  const detail=row=>owner('detail',{id:row.id})
  const reopen=fn=>{
    lib.close()
    if (fn) {
      const db=new DatabaseSync(join(dir,'library.sqlite'))
      try { fn(db) } finally { db.close() }
    }
    lib=createLibrary(dir)
  }
  return {dir,owner,create,edit,agent,propose,decide,detail,reopen}
}

test('owner edits keep the first material verbatim and never convert private notes to sources',t=>{
  const {create,edit,agent,detail,reopen}=fixture(t)
  const first=create({evidence:note})
  assert.equal(create({evidence:note}).id,first.id)
  assert.deepEqual(texts(first),[draft.body])
  assert.equal(first.sources[0].source,'本人')
  assert.ok(Number.isSafeInteger(first.sources[0].at) && first.sources[0].at<=first.updatedAt)
  let current=first
  for(let n=1;n<=5;n++)current=edit(current,{body:'修改后的笔记 '+n,evidence:n===5?'':note+n})
  assert.deepEqual(current.sources,first.sources)
  assert.equal(edit(current,{body:current.body}).revision,current.revision)
  assert.deepEqual(agent.recall({query:'交互尽量简洁'}),[])
  const seen=agent.recall({query:'修改后的笔记'})
  assert.equal(seen.length,1)
  assert.equal('sources' in seen[0],false)
  assert.throws(()=>edit(current,{sources:[{source:'本人',text:'伪造'}]}))
  reopen()
  assert.deepEqual(detail(first).sources,first.sources)
})

test('only an explicit original retains raw text, with owner-only search and idempotent retries',t=>{
  const {owner,create,edit,agent}=fixture(t)
  const original='Agent 回复\n原始回复保留标记'
  const retained=create({original,evidence:note})
  assert.deepEqual(texts(retained),[original])
  assert.equal(create({original,evidence:note}).id,retained.id)
  const without=create({evidence:note})
  assert.notEqual(without.id,retained.id)
  assert.deepEqual(texts(without),[draft.body])
  const updated=edit(retained,{original:proof})
  assert.deepEqual(texts(updated),[original,proof])
  assert.equal(edit(updated,{original:proof}).revision,updated.revision)
  const query='原始回复保留标记'
  const hits=owner('list',{query})
  assert.equal(hits.count,1)
  assert.equal(hits.items[0].id,retained.id)
  assert.ok(!JSON.stringify(hits).includes(query))
  assert.deepEqual(agent.recall({query}),[])
  for(const invalid of [' ','\0',{},['forged']])assert.throws(()=>edit(updated,{original:invalid}))
})

test('only reviewed material joins a document; undo restores the previous source set atomically',t=>{
  const {owner,create,propose,decide,detail,agent}=fixture(t)
  const first=create({evidence:note})
  for(const payload of [{sources:[]},{source:'本人'},{original:'伪造'}])assert.throws(()=>propose(first,payload))
  const rejected=propose(first,{evidence:'未采用的原话'})
  decide(rejected,'reject')
  const pending=propose(first)
  assert.notEqual(pending.id,rejected.id)
  assert.deepEqual(texts(detail(pending)),[proof])
  assert.deepEqual(detail(first).sources,first.sources)
  assert.throws(()=>decide(pending,'approve',{sources:[]}))
  const merged=decide(pending,'approve',{body:'交互保持简洁，按需展开。'})
  assert.equal(merged.id,first.id)
  assert.equal(merged.evidence,note)
  assert.deepEqual(texts(merged),[draft.body,proof])
  assert.equal(merged.sources[1].source,'示例工具')
  assert.deepEqual(merged.sources[1],detail(pending).sources[0])
  assert.deepEqual(texts(owner('version',{id:first.id,revision:first.revision})),[draft.body])
  assert.deepEqual(agent.recall({query:'第一段保留原话'}),[])
  assert.equal('sources' in agent.recall({query:'按需展开'})[0],false)
  const restored=decide(merged,'undo')
  assert.deepEqual(restored.sources,first.sources)
  const again=detail(pending)
  assert.equal(again.status,'pending')
  assert.deepEqual(decide(again).sources,merged.sources)
})

test('old records use their initial input and approved lineage, never rejected or undone evidence',t=>{
  const {owner,create,edit,propose,decide,detail,reopen}=fixture(t)
  const first=create({evidence:note})
  const merged=decide(propose(first))
  const undone=decide(propose(merged,{evidence:'这次已经撤销'}))
  const back=decide(undone,'undo')
  const changed=edit(back,{body:'更新说明',evidence:'私人笔记'})
  reopen(db=>db.exec("UPDATE items SET data=json_remove(data,'$.sources'); UPDATE versions SET data=json_remove(data,'$.sources')"))
  assert.deepEqual(texts(detail(changed)),[draft.body,proof])
  assert.deepEqual(texts(owner('version',{id:first.id,revision:undone.revision})),[draft.body,proof,'这次已经撤销'])
  reopen(db=>{
    assert.equal(db.prepare("SELECT count(*) AS n FROM items WHERE json_type(data,'$.sources') IS NOT NULL").get().n,0)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2)
  })
  assert.deepEqual(texts(edit(changed,{body:'再次编辑'})),[draft.body,proof])
})

test('a private restore includes source snapshots even after former proposal pairs are detached',t=>{
  const {dir,owner,create,edit,propose,decide,detail}=fixture(t)
  const first=create({evidence:note})
  const merged=decide(propose(first))
  const latest=edit(merged,{evidence:'',body:'归档前的正式版本。'})
  const args={file:join(dir,'sources.coclon'),password:'synthetic demo passphrase'}
  assert.equal(owner('backup',args).records,1)
  const preview=owner('inspect',args)
  assert.equal(preview.versions,2)
  assert.ok(!JSON.stringify(preview).includes('原话'))
  const {projectId}=owner('recover',{...args,confirm:true,stamp:preview.stamp})
  const copy=detail(owner('list',{projectId}).items[0])
  assert.equal(copy.scope,'private')
  assert.deepEqual(copy.sources,latest.sources)
  assert.deepEqual(texts(copy),[draft.body,proof])
  assert.deepEqual(owner('version',{id:copy.id,revision:1}).sources,first.sources)
})
