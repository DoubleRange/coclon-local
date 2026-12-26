import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const kinds = ['memory', 'skill', 'judgment']
const maxBytes = 2 * 1024 * 1024
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }) }
const conflict = () => fail('内容已变化，请刷新后重新核对', 409)
function text(value, label, limit, required = false) {
  if (typeof value !== 'string' || value.includes('\0') || value.length > limit) fail(label + '格式或长度不正确')
  if (required && !value.trim()) fail('请填写' + label)
  return value
}
function object(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('提交的数据格式不正确')
}
function agentArgs(input, keys) {
  object(input)
  for (const key of Object.keys(input)) {
    if (!keys.includes(key) || input[key] == null) fail('工具参数不正确')
  }
}
function summary({ id, revision, projectId, kind, title, group, when, except }) {
  return { id, revision, projectId, kind, title, group, when, except }
}
function filesFor(input, kind) {
  if (!Array.isArray(input) || input.length > 1024 || (kind !== 'skill' && input.length)) fail('请检查技能文件列表')
  const seen = new Set()
  let bytes = 0
  const files = input.map(file => {
    object(file)
    const path = text(file.path, '文件路径', 512, true).normalize('NFC')
    const key = path.toLowerCase()
    const parts = key.split('/')
    if (/[\\:*?"<>|\u0000-\u001f]/u.test(path) || parts.some(s => !s || /[. ]$/u.test(s) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/u.test(s) || s === '.git') ||
      parts[0] === 'skill.md' || seen.has(key)) fail('技能文件路径不安全、重复或与主文件冲突')
    seen.add(key)
    const content = text(file.content, '文件内容', maxBytes)
    bytes += Buffer.byteLength(content)
    if (bytes > maxBytes) fail('技能附属文件合计不能超过 2 MB', 413)
    return { path, content }
  })
  for (const key of seen) {
    let parent = key
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'))
      if (seen.has(parent)) fail('技能文件与文件夹路径冲突')
    }
  }
  return files
}

// No optional FTS extensions or remote embedding process. Whole words carry
// most of the weight. Adjacent Han pairs recover terms split by the tokenizer.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set(('怎么 如何 是 什么 如何 能 不能 可以 需要 帮 帮忙 我 你 他 我们 这个 这些 那个 一下 给 请 要 有 的 和 与 了 或 就 从 用 在 把 做 一个 关于 进行 方案 问题 ' +
  'a an and are as at be by can do for from help how i in is it me my of on or please the this to what when with you').split(' '))
const normalize = s => s.normalize('NFKC').toLowerCase()
function terms(raw, limit = 16000) {
  const found = new Map()
  const add = t => { if (!stop.has(t) && (found.size < limit || found.has(t))) found.set(t, (found.get(t) || 0) + 1) }
  const s = normalize(raw.replace(/([a-z])([A-Z])/g, '$1 $2'))
  for (const { segment, isWordLike } of segmenter.segment(s)) {
    if (found.size >= limit) break
    if (!isWordLike || segment.length > 96) continue
    if (segment.length === 1 && !/\p{Script=Han}/u.test(segment)) continue
    add(segment)
    if (/^[a-z]{4,}s$/.test(segment) && !/(ss|us|is)$/.test(segment)) add(segment.slice(0, -1))
  }
  for (const [run] of s.matchAll(/\p{Script=Han}{2,}/gu)) {
    if (found.size >= limit) break
    for (let i = 1; i < run.length && found.size < limit; i++) {
      const pair = run.slice(i - 1, i + 1)
      if (!stop.has(pair)) add('~' + pair)
    }
  }
  return found
}

function indexTerms(item) {
  const weights = new Map()
  const add = (s, boost, privateOnly = false) => {
    const words = terms(s)
    for (const [word, count] of words) {
      const score = boost * (2 * count / (count + 1))
      const entry = weights.get(word) || { owner:0, agent:0 }
      entry.owner = Math.max(entry.owner, score)
      if (!privateOnly) entry.agent = Math.max(entry.agent, score)
      weights.set(word, entry)
    }
  }
  add(item.when, 9)
  add(item.title, 7)
  add(item.group, 4)
  add(item.body, 2.5)
  add(item.except, 1.5, true)
  for (const scene of item.scenes || []) add(scene, 4)
  add(item.evidence, 1, true)
  for (const { path, content } of item.files) {
    if (/\.(md|mdx|markdown|txt|rst|adoc)$/i.test(path)) add(content, 1)
  }
  return weights
}

const ddl = `
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE
  );
  INSERT OR IGNORE INTO projects VALUES ('global', '通用', '通用');
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    kind TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER NOT NULL,
    updated INTEGER NOT NULL, digest TEXT NOT NULL, data TEXT NOT NULL,
    undo_rev INTEGER, paired_id TEXT, merge_token TEXT
  );
  CREATE INDEX IF NOT EXISTS item_scope ON items(project_id, status, kind);
  CREATE INDEX IF NOT EXISTS item_digest ON items(status, digest);
  CREATE TABLE IF NOT EXISTS versions (
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, data TEXT NOT NULL, undo_rev INTEGER,
    paired_id TEXT, merge_token TEXT, PRIMARY KEY(item_id, revision)
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL, title TEXT NOT NULL, action TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS event_scope ON events(project_id, id);
  CREATE TABLE IF NOT EXISTS postings (
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, word TEXT NOT NULL,
    weight REAL NOT NULL, agent_weight REAL NOT NULL, PRIMARY KEY(item_id, word)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS word_lookup ON postings(word, item_id);
`

function fields(input, base = {}) {
  const value = { ...base, ...input }
  const { kind } = value
  if (!kinds.includes(kind)) fail('请选择生命叙事、知识库或技能')
  const body = text(value.body, '正文', maxBytes, true)
  if (Buffer.byteLength(body) > maxBytes) fail('正文不能超过 2 MB', 413)
  return {
    kind,
    title: text(value.title, '标题', 300, true).trim(),
    body,
    group: text(value.group ?? '', '分组', 200).trim(),
    when: text(value.when ?? '', '适用条件', 16000),
    except: text(value.except ?? '', '例外', 16000),
    evidence: text(value.evidence ?? '', '依据', 64000),
    source: text(value.source ?? 'local', '来源', 500),
    externalKey: text(value.externalKey ?? '', '导入标识', 1024),
    files: filesFor(value.files ?? [], kind),
  }
}

function digest(item) {
  const { id, revision, updatedAt, status, archivedFrom, sources, ...content } = item
  // A retry gets a different clock reading. An explicitly retained original,
  // however, distinguishes two otherwise identical edited documents.
  if (sources?.length && !(sources.length===1 && sources[0].source===item.source &&
      sources[0].text===(item.status==='pending' && item.evidence.trim() ? item.evidence : item.body))) {
    content.sources = sources.map(({source,text}) => ({source,text}))
  }
  return createHash('sha256').update(JSON.stringify({
    ...content, files: [...content.files].sort((a, b) => a.path.localeCompare(b.path)),
  })).digest('hex')
}

// Private, immutable inputs to a document. A pending record's evidence
// comes from the submission. An owner's editable evidence is a private
// note, never proof of what they originally said.
function material(value, at, original) {
  const pending = value.status==='pending' || value.archivedFrom==='pending'
  const raw = original ?? (pending && value.evidence.trim() ? value.evidence : value.body)
  text(raw, '原始材料', maxBytes, true)
  if (Buffer.byteLength(raw)>maxBytes) fail('原始材料不能超过 2 MB', 413)
  return { source:original===undefined ? value.source : '手动保留', at, text:raw }
}
function appendSources(prior, incoming) {
  const sources = [...prior]
  for (const entry of incoming) {
    if (!sources.some(s => s.source===entry.source && s.text===entry.text)) sources.push(entry)
  }
  return sources
}

export function createStore(dir, desktop) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // Never expose a desktop library through the legacy project/name API.
  const db = new DatabaseSync(join(dir, desktop ? 'library.sqlite' : 'store.sqlite'))

  const sql = query => db.prepare(query)
  const get = (query, ...args) => sql(query).get(...args)
  const all = (query, ...args) => sql(query).all(...args)
  const run = (query, ...args) => sql(query).run(...args)
  function item(row) {
    const value = JSON.parse(row.data)
    if (desktop && !value.sources) value.sources = legacySources(value)
    return value
  }
  // Read pre-document libraries in place, without rewriting them at startup.
  // Follow the undo chain (never every historical revision): rejected or
  // undone proposals are not inputs to the current document. Only use a
  // linked submission's original draft, not the target's mutable notes.
  function legacySources(value) {
    const initial = value.revision===1 ? value : JSON.parse(
      get('SELECT data FROM versions WHERE item_id=? AND revision=1',value.id)?.data || 'null')
    if (!initial) return []
    const first = initial.sources || [material(initial,initial.updatedAt)]
    if (value.revision===1 || initial.targetId) return first
    const drafts = all(`WITH RECURSIVE lineage(revision,undo_rev,paired_id) AS (
      SELECT revision,undo_rev,paired_id FROM items WHERE id=? AND revision=?
      UNION ALL SELECT revision,undo_rev,paired_id FROM versions WHERE item_id=? AND revision=?
      UNION ALL SELECT v.revision,v.undo_rev,v.paired_id FROM lineage l
        JOIN versions v ON v.item_id=? AND v.revision=l.undo_rev AND v.revision<l.revision
    ) SELECT v.data FROM lineage l JOIN versions v ON v.item_id=l.paired_id AND v.revision=1
      ORDER BY l.revision`,value.id,value.revision,value.id,value.revision,value.id)
    return appendSources(first,drafts.map(row=>JSON.parse(row.data))
      .filter(draft=>draft.status==='pending' && draft.targetId===value.id)
      .map(draft=>material(draft,draft.updatedAt)))
  }
  function atomic(write, operation) {
    let started = false
    try {
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      started = true
      const result = operation()
      db.exec('COMMIT')
      return result
    } catch (error) {
      if (started) db.exec('ROLLBACK')
      if (error.errcode === 5 || error.errcode === 6) fail('资料正在保存，请稍后重试', 409)
      throw error
    }
  }
  function projectId(id) {
    if (!get('SELECT id FROM projects WHERE id=?', text(id, '项目', 128, true))) fail('找不到该项目', 404)
    return id
  }
  function current(id, revision) {
    const row = get('SELECT * FROM items WHERE id=?', text(id, '条目标识', 128, true))
    if (!row) fail('找不到该条目', 404)
    if (row.revision !== revision) conflict()
    return row
  }
  function index(value) {
    const insert = sql('INSERT INTO postings(item_id,word,weight,agent_weight) VALUES (?,?,?,?)')
    for (const [word, { owner, agent }] of indexTerms(value)) insert.run(value.id, word, owner, agent)
  }
  // The original index mixed private evidence with shared terms. Rebuild it
  // once, under the write lock, without touching records or revision history.
  try {
    db.exec(ddl)
    atomic(true, () => {
      if (get("SELECT name FROM pragma_table_info('postings') WHERE name='agent_weight'")) return
      db.exec('ALTER TABLE postings ADD COLUMN agent_weight REAL NOT NULL DEFAULT 0; DELETE FROM postings')
      for (const row of all("SELECT id FROM items WHERE status='active'")) index(item(get('SELECT data FROM items WHERE id=?',row.id)))
    })
  } catch (error) {
    db.close()
    throw error
  }
  function put(before, next, action, pointer = {}) {
    const revision = before ? before.revision + 1 : 1
    const updatedAt = Math.max(Date.now(), (before?.updated || 0) + 1)
    const value = { ...next, revision, updatedAt }
    if (before) {
      run('INSERT INTO versions VALUES (?,?,?,?,?,?)', before.id, before.revision,
        before.data, before.undo_rev, before.paired_id, before.merge_token)
    }
    run(`INSERT INTO items(id,project_id,kind,status,revision,updated,digest,data,undo_rev,paired_id,merge_token)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      project_id=excluded.project_id,kind=excluded.kind,status=excluded.status,revision=excluded.revision,updated=excluded.updated,digest=excluded.digest,
      data=excluded.data,undo_rev=excluded.undo_rev,paired_id=excluded.paired_id,merge_token=excluded.merge_token`,
      value.id, value.projectId, value.kind, value.status, revision, updatedAt, digest(value), JSON.stringify(value),
      pointer.undo_rev === undefined ? before?.revision ?? null : pointer.undo_rev,
      pointer.paired_id ?? null, pointer.merge_token ?? null)
    run('INSERT INTO events(item_id,project_id,title,action,source,at) VALUES (?,?,?,?,?,?)',
      value.id, value.projectId, value.title, action, value.source, updatedAt)
    run('DELETE FROM postings WHERE item_id=?', value.id)
    if (value.status === 'active' && value.scope !== 'private') index(value)
    desktop?.onWrite(value, action)
    return value
  }
  function checkTarget(value) {
    const target = get("SELECT * FROM items WHERE id=? AND project_id=? AND status='active'",
      text(value.targetId, '目标条目', 128, true), value.projectId)
    if (!target || target.revision !== value.targetRevision || target.kind !== value.kind) conflict()
    return target
  }
  function save(input, fromAgent = false) {
    object(input)
    const row = input.id ? current(input.id, input.revision) : null
    const previous = row ? item(row) : null
    const status = input.status ?? previous?.status ?? 'active'
    if (!['active', 'pending'].includes(status) || (previous && status !== previous.status)) fail('请通过审核或恢复操作更改条目状态', 409)
    const project = projectId(input.projectId ?? previous?.projectId ?? 'global')
    if (previous && (project !== previous.projectId ||
        (input.kind && input.kind !== previous.kind && (!desktop || previous.targetId || previous.files.length)))) conflict()
    const targetId = input.targetId ?? previous?.targetId
    const targetRevision = input.targetRevision ?? previous?.targetRevision
    if (previous && (targetId !== previous.targetId || targetRevision !== previous.targetRevision)) conflict()
    let base = previous
    if (targetId) {
      if (status !== 'pending') fail('修改建议须先审核')
      const target = checkTarget({ projectId:project, kind:input.kind ?? previous?.kind, targetId, targetRevision })
      base ??= item(target)
    } else if (targetRevision !== undefined) fail('缺少建议对应的目标条目')
    const next = {
      id: previous?.id || randomUUID(), projectId: project, status, ...fields(input, base || {}),
      ...desktop?.attributes(input,base),
      ...(targetId ? { targetId, targetRevision } : {}),
    }
    if (desktop) {
      // Never copy the target's private material into a pending suggestion.
      // Original is accepted only on the owner's direct editing path.
      const original = !fromAgent && status==='active' ? input.original : undefined
      const incoming = previous && original===undefined ? [] : [material(next,Date.now(),original)]
      next.sources = appendSources(previous?.sources || [],incoming)
    }
    const fingerprint = digest(next)
    if (row && (row.digest === fingerprint || (desktop && digest(previous)===fingerprint))) return previous
    if (!row) {
      // Once an owner has reviewed or edited a proposal, deduplication must
      // not reveal their private changes through the returned id or revision.
      const duplicate = get(`SELECT data FROM items WHERE status=? AND digest=?
        ${fromAgent ? 'AND revision=1' : ''}`, status, fingerprint)
      if (duplicate) return item(duplicate)
    }
    return put(row, next, row ? 'update' : status === 'pending' ? 'submit' : 'create')
  }

  // Undo follows the previous state, not current revision - 1. Revisions always
  // advance, including on undo, so an old review cannot silently become valid.
  function rewind(row, targetRevision) {
    const prior = get('SELECT * FROM versions WHERE item_id=? AND revision=?', row.id, row.undo_rev)
    if (!prior) fail('没有可撤销的修改', 409)
    const restored = item(prior)
    if (targetRevision) restored.targetRevision = targetRevision
    return put(row, restored, 'undo', prior)
  }
  function undo(row) {
    if (!row.paired_id) return rewind(row)
    const peer = get('SELECT * FROM items WHERE id=?', row.paired_id)
    if (peer && peer.merge_token !== row.merge_token) conflict()
    if (!peer) {
      if (row.status === 'active') return rewind(row)
      conflict()
    }
    const [target, suggestion] = row.status === 'active' ? [row, peer] : [peer, row]
    const active = rewind(target)
    const pending = rewind(suggestion, active.revision)
    return row.id === target.id ? active : pending
  }
  function decide(input) {
    object(input)
    const { id, revision, action } = input
    const row = current(id, revision)
    let value = item(row)
    if (action === 'undo') return undo(row)
    if (action === 'delete') {
      if (value.status !== 'archived') fail('请先归档再永久删除', 409)
      run('DELETE FROM items WHERE id=?', id)
      return { id, deleted: true }
    }
    if (action === 'approve' && value.status === 'pending') {
      if (desktop) value = desktop.approval(value, input)
      if (!value.targetId) {
        // Saving only the incoming quote must not copy the other document
        // into this one's undo history or subsequent portable backup.
        const prior=desktop && input.separate===true?{...row,data:JSON.stringify(value)}:row
        return put(prior, { ...value, status:'active' }, action)
      }
      const target = checkTarget(value)
      const base = item(target)
      const token = randomUUID()
      const merged = { ...base, ...fields(value), ...desktop?.attributes(value,base),
        externalKey:base.externalKey, evidence:value.evidence || base.evidence }
      if (desktop) {
        merged.sources = appendSources(base.sources,value.sources)
        // Older clients display the latest quote in evidence. Keep that
        // convenience only while it hasn't become the owner's own note.
        if (base.evidence.trim() && !base.sources.some(s=>s.text===base.evidence)) merged.evidence=base.evidence
      }
      put(row, { ...value, status:'archived', archivedFrom:'pending' }, action,
        { paired_id:target.id, merge_token:token })
      return put(target, merged, action, { paired_id:id, merge_token:token })
    }
    if ((action === 'reject' && value.status === 'pending') ||
      (action === 'archive' && value.status === 'active')) {
      return put(row, { ...value, status:'archived', archivedFrom:value.status }, action)
    }
    if (action === 'restore' && value.status === 'archived') {
      if (row.merge_token) return undo(row)
      const { archivedFrom, ...base } = value
      return put(row, { ...base, status:archivedFrom }, action)
    }
    fail('当前状态不支持这个操作', 409)
  }

  function recall(input, forAgent = false, allowed) {
    object(input)
    const { query, kinds:filter = kinds, limit = 6 } = input
    const project = projectId(input.projectId ?? 'global')
    if (!Array.isArray(filter) || !filter.every(kind => kinds.includes(kind))) fail('资料类型不正确')
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail('返回条数须在 1 到 50 之间')
    const phrase = text(query, '检索内容', 32000).trim()
    if (!phrase || !filter.length) return []
    const words = [...terms(phrase, 256).keys()]
    if (!words.length) return []
    // Exclude private matches before computing term frequencies and ranking.
    const weight = forAgent ? 'p.agent_weight' : 'p.weight'
    const rows = all(`SELECT p.item_id,p.word,${weight} AS weight,i.project_id,i.updated
      FROM postings p JOIN items i ON i.id=p.item_id
      WHERE ${weight}>0 AND p.word IN (SELECT value FROM json_each(?))
      AND ${allowed ? 'i.id IN (SELECT value FROM json_each(?))' : "i.project_id IN ('global',?)"}
      AND i.status='active' AND i.kind IN (SELECT value FROM json_each(?))`,
      JSON.stringify(words), allowed ? JSON.stringify(allowed) : project, JSON.stringify(filter))
    const df = new Map()
    for (const { word } of rows) df.set(word,(df.get(word)||0) + 1)
    const ranked = new Map()
    for (const { item_id:id, word, weight, project_id, updated } of rows) {
      const pair = word.startsWith('~')
      // One matching character inside a longer sentence is rarely relevant.
      if (word.length === 1 && phrase.length > 1) continue
      const doc = ranked.get(id) || { id, score:0, pairs:0, hits:0, updated }
      if (pair) doc.pairs++
      else doc.hits++
      const rarity = 1 + 1 / Math.sqrt(df.get(word))
      doc.score += weight * rarity * (pair ? 0.28 : 1) * (project_id === project ? 1.2 : 1)
      ranked.set(id, doc)
    }
    return [...ranked.values()]
      .filter(doc => doc.hits || doc.pairs >= 2 || (phrase.length === 2 && doc.pairs))
      .sort((a,b) => b.score - a.score || b.updated - a.updated || a.id.localeCompare(b.id))
      .slice(0,limit).map(({ id }) => {
        const value = item(get('SELECT data FROM items WHERE id=?', id))
        return forAgent ? { ...summary(value), body:value.body } : value
      })
  }

  function bindAgent(binding) {
    agentArgs(binding, ['projectId','agent'])
    const project = projectId(binding.projectId)
    if (project === 'global') fail('请选择具体项目，通用区只读')
    const source = text(binding.agent, 'Agent 名称', 100, true).trim()
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(binding.agent)) fail('请检查 Agent 名称')

    return {
      recall: input => atomic(false, () => {
        agentArgs(input, ['query','kinds','limit'])
        return recall({ ...input, projectId:project }, true)
      }),
      listSkills: (input = {}) => atomic(false, () => {
        agentArgs(input, [])
        const rows = sql(`SELECT data FROM items WHERE project_id IN ('global',?)
          AND status='active' AND kind='skill' ORDER BY project_id=? DESC,updated DESC,rowid DESC`)
        const skills = []
        for (const row of rows.all(project, project)) {
          const value = item(row)
          skills.push({ ...summary(value), files:['SKILL.md', ...value.files.map(file => file.path)] })
        }
        return skills
      }),
      readSkill: input => atomic(false, () => {
        agentArgs(input, ['id','path'])
        const id = text(input.id, '技能标识', 128, true)
        const path = text(input.path ?? 'SKILL.md', '技能路径', 512, true).normalize('NFC')
        const row = get(`SELECT data FROM items WHERE id=? AND project_id IN ('global',?)
          AND status='active' AND kind='skill'`, id, project)
        if (!row) fail('找不到技能或文件', 404)
        const value = item(row)
        const content = path === 'SKILL.md' ? value.body : value.files.find(file => file.path === path)?.content
        if (content === undefined) fail('找不到技能或文件', 404)
        return { id, revision:value.revision, projectId:value.projectId, path, content }
      }),
      propose: input => atomic(true, () => {
        agentArgs(input, ['kind','title','body','group','when','except','evidence','files','targetId','targetRevision'])
        if (!kinds.includes(input.kind)) fail('请选择生命叙事、知识库或技能')
        text(input.body, '正文', maxBytes, true)
        if (input.targetId !== undefined || input.targetRevision !== undefined) {
          text(input.targetId, '目标条目', 128, true)
          if (!Number.isSafeInteger(input.targetRevision) || input.targetRevision < 1) fail('请提供目标条目的版本')
        }
        if (input.files !== undefined) {
          if (!Array.isArray(input.files) || input.files.length > 1024) fail('请检查技能文件列表')
          for (const file of input.files) agentArgs(file, ['path','content'])
        }
        // Never inherit the target's private evidence into a proposal digest.
        // Otherwise comparing duplicate IDs could confirm a guess about it.
        const { id, revision, status } = save({
          ...input, evidence:input.evidence ?? '', projectId:project, source, status:'pending',
        }, true)
        return { id, revision, status }
      }),
    }
  }

  function projects() {
    return all('SELECT id,name FROM projects ORDER BY rowid').map(row => ({ ...row }))
  }
  function activity(project) {
    return all(`SELECT id,project_id AS projectId,item_id AS itemId,title,action,source,at
      FROM events ${project ? 'WHERE project_id=?' : ''} ORDER BY id DESC LIMIT 200`,
      ...(project ? [project] : [])).map(row => ({ ...row, id:String(row.id) }))
  }
  function review(id) {
    const choices = projects()
    const project = id == null || id === '' ? choices.find(p => p.id !== 'global')?.id ?? 'global' : projectId(id)
    const items = all(`SELECT i.data,i.undo_rev,i.paired_id,i.merge_token,p.id AS peer,p.merge_token AS peer_token
      FROM items i LEFT JOIN items p ON p.id=i.paired_id
      WHERE i.project_id=? ORDER BY i.updated DESC,i.rowid DESC`, project).map(row => {
      const value = item(row)
      value.canUndo = row.undo_rev !== null
      if (row.paired_id) {
        value.pairedId = row.paired_id
        value.canUndo &&= row.peer ? row.merge_token === row.peer_token : value.status === 'active'
      }
      return value
    })
    return { projects:choices, projectId:project, items, activity:activity(project) }
  }

  let closed = false
  function close() { if (!closed) { db.close(); closed = true } }
  if (desktop) {
    try {
      return desktop.open({ db, sql, get, all, run, atomic, item, projectId, current,
        put, save, decide, recall, projects, close, fields, digest, agentArgs, summary })
    } catch (err) { close(); throw err }
  }
  return {
    bindAgent,
    close,
    review: project => atomic(false, () => review(project)),
    snapshot: () => atomic(false, () => ({
      projects: projects(),
      items: all('SELECT data FROM items ORDER BY updated DESC,rowid DESC').map(item),
      activity: activity(),
    })),
    createProject: input => atomic(true, () => {
      object(input)
      const name = text(input.name,'项目名称',160,true).trim()
      const key = normalize(name)
      if (get('SELECT id FROM projects WHERE name_key=?', key)) fail('已有同名项目', 409)
      const id = randomUUID()
      run('INSERT INTO projects VALUES (?,?,?)', id, name, key)
      return { id, name }
    }),
    save: input => atomic(true, () => save(input)),
    decide: input => atomic(true, () => decide(input)),
    recall: input => atomic(false, () => recall(input)),
    history: id => all('SELECT data FROM versions WHERE item_id=? ORDER BY revision DESC', text(id,'条目标识',128,true)).map(item),
  }
}

