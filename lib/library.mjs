import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { isAbsolute, relative, sep, basename } from 'node:path'
import { routeProject } from './routing.mjs'
import { scanSkills, matchesPreview } from './skill-discovery.mjs'
import { realpathSync, statSync } from 'node:fs'
import { createStore } from './store.mjs'
import { classify, fromPrompt, matchesException, personalSignal, personalTypes, promptFragment, explicitReminder, subtypes, sensitive, declinesRecording, guessScene } from './classify.mjs'
import { modelAllowed, annotation } from './recognition.mjs'
import { decisionService } from './decisions.mjs'
import { relatedDocument } from './documents.mjs'
import { semanticService } from './semantic.mjs'
import { backupService } from './backup.mjs'
import { reminderRuntime } from './connection-config.mjs'
import {matchTask,contextOrder,declinesContext} from './task-context.mjs'

const schema = `
  CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS catalog (
    id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, subtype TEXT NOT NULL, scenes TEXT NOT NULL,
    title TEXT NOT NULL, source TEXT NOT NULL, section TEXT NOT NULL,
    preview TEXT NOT NULL, exception TEXT NOT NULL, target_id TEXT, attachment_count INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS catalog_scope ON catalog(scope);
  CREATE TABLE IF NOT EXISTS connectors (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
    label TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, hook_hash TEXT UNIQUE, folder TEXT NOT NULL,
    scenes TEXT NOT NULL, can_read INTEGER NOT NULL, can_propose INTEGER NOT NULL,
    created INTEGER NOT NULL, last_seen INTEGER, last_hook INTEGER
  );
  CREATE TABLE IF NOT EXISTS signals (
    id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL UNIQUE, due INTEGER NOT NULL, shown INTEGER,
    session TEXT
  );
  CREATE INDEX IF NOT EXISTS signals_due ON signals(shown, due);
  CREATE TABLE IF NOT EXISTS scene_names (name TEXT PRIMARY KEY, folded TEXT NOT NULL UNIQUE);
`

export function reject(message, statusCode=400) {
  throw Object.assign(new Error(message), {statusCode})
}
const lower = s => s.normalize('NFKC').trim().toLowerCase()
const sha = s => createHash('sha256').update(s).digest('hex')
function line(value, max=100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) {
    reject('请填写有效的名称，长度不超过 ' + max + ' 个字符')
  }
  return value.trim()
}
const localProjects = context => context.projects().filter(p=>p.id !== 'global')
const time = () => Date.now()
const nonblank = value => typeof value === 'string' && value.trim()


function normalizeScenes(list) {
  if (!Array.isArray(list) || list.length > 16) reject('场景请限制在 16 个以内')
  const entries = new Map()
  for (const raw of list) {
    const name = line(raw,48)
    if (/[，、,;；|]/u.test(name)) reject('多个场景请用逗号分开')
    entries.set(lower(name),name)
  }
  return [...entries.values()]
}
export function attributes(input, base) {
  const v = {...base, ...input}
  const scope = v.scope ?? 'private'
  const subtype = v.subtype || ({ memory:'note',skill:'method',judgment:'preference' })[v.kind]
  if (!Object.hasOwn(subtypes,v.kind) || !Object.hasOwn(subtypes[v.kind],subtype)) reject('请选择适当的资料类别')
  if (!['private','project','scene','agents'].includes(scope)) reject('请选择可见范围')
  if (personalTypes.includes(subtype) && scope !== 'private') reject('个人档案和感悟只供本人查看')
  if (scope !== 'private' && [v.title,v.body,v.group,v.when,v.except,...(v.files||[]).map(f=>f.content)].some(s=>s && personalSignal(s))) {
    reject('发现个人自述，请选择「仅自己」，或先把私人内容移出这条资料。')
  }
  if (subtype === 'decision' && scope === 'scene') reject('项目决定不能直接跨项目使用')
  const scenes = personalTypes.includes(subtype) ? [] : normalizeScenes(v.scenes || [])
  if (scope === 'scene' && !scenes.length) reject('请先指定适用场景')
  return { scope, subtype, scenes,...(scope==='agents'?{readers:v.readers||[]}:{}) }
}

function labelProjection(value) {
  return [value.id, value.scope, value.subtype, JSON.stringify(value.scenes),
    value.title, value.source, value.group, Array.from(value.body.slice(0,320)).slice(0,136).join(''),
    value.except, value.targetId ?? null, value.files.length]
}
const personal = subtype => personalTypes.includes(subtype)

// Detect a possible revision locally. A model supplies no record identifiers
// and sees neither existing contents nor private evidence. Sharing a scene or
// using the word "replace" alone is never enough to select a previous rule.
const compactRule = s => lower(s).replace(/[\s\p{P}]/gu,'')
const replaceRule = /改主意|改为|改成|改回|更正|修正|不再|取消.{0,8}(?:限制|要求)|不能破例|取代|替换|推翻|instead of|no longer|changed my mind/iu
const extendRule = /(?:^|[\s，。；,;])(?:我|请|另外)?(?:再)?(?:补充(?:一点|一下|一条|一个(?:条件|例外)|[，：,:])|加一条(?:规则|例外|要求)|加个例外|还有一个例外|另一个条件|additional condition|add an exception)/iu
function revisionMode(old, next, scene, intent) {
  const a=compactRule(old.body), b=compactRule(next.body)
  if(!a || !b || a===b)return ''
  const sceneText=compactRule(scene)
  const terms=s=>{
    const found=new Set()
    // Match a numeric limit to its unit in a later qualification, e.g.
    // “近五年” and “年份不受限制”, without treating the number as the topic.
    for(const [,unit,period,amount] of s.matchAll(/[零一两二三四五六七八九十百千万0-9](年|月|天|字|页|次)|(年|月)份|(天|字|页|次)数/gu))
      found.add('#'+(unit||period||amount))
    // Do not match on generic commands or on the scene name itself.
    for(const piece of lower(s).split(/[\s\p{P}]+|(?:请)?记住|以后|今后|每次|往后|我希望|改主意|不再|优先|默认|补充|要求|规则|偏好|改为|改成/gu)){
      if(!piece)continue
      for(let i=1;i<piece.length;i++){
        const pair=piece.slice(i-1,i+1)
        if(!sceneText.includes(pair) && !(sceneText.includes(pair[0]) && sceneText.includes(pair[1])))found.add(pair)
      }
    }
    return found
  }
  const previous=terms(old.body), incoming=terms(next.body)
  const overlap=[...incoming].filter(token=>previous.has(token)).length
  const sameTitle=compactRule(old.title)===compactRule(next.title) && terms(old.title).size>0
  if(!overlap || (!sameTitle && overlap<2))return ''
  // Supplements keep the old text verbatim. A review must never depend on a
  // provider composing an accurate replacement from unseen earlier material.
  return intent==='extend' && !b.includes(a)?'extend':'replace'
}

// Limit the wait for an opt-in model without changing the original Stop
// deadline. A slow response must never mutate a suggestion already shown.
const modelGraceMs=12000

export function createLibrary(dir) {
  let api
  const plugin = {
    attributes,
    open(ctx) {
      api = desktop(ctx, dir)
      return api
    },
    onWrite(value,action) { api.index(value,action) },
    approval(value,input) { return api.approve(value,input) },
  }
  return createStore(dir,plugin)
}

function desktop(ctx, dir) {
  const {db, get, run, all, sql, current, atomic, item, summary, fields, save, decide, agentArgs} = ctx
  const read = fn => atomic(false,fn)
  const write = fn => atomic(true,fn)
  const pref = (key, fallback) => {
    const row = get('SELECT value FROM preferences WHERE key=?',key)
    return row ? JSON.parse(row.value) : fallback
  }
  const set = (key, value) => run('INSERT OR REPLACE INTO preferences VALUES(?,?)',key,JSON.stringify(value))
  const project = id => {
    if (id === 'global') reject('请选择具体项目')
    return ctx.projectId(id)
  }
  const route=(options)=>routeProject(localProjects(ctx),get("SELECT id FROM projects WHERE id!='global' ORDER BY rowid LIMIT 1").id,options)
  function recipients(scope,prior,confirmed) {
    if(scope!=='agents'){
      if(confirmed!==undefined)reject('请重新核对共享范围')
      return {}
    }
    // Approval is a snapshot. A newly connected client must not inherit
    // earlier approvals. Leaving this scope and undoing restores its snapshot.
    const previous=prior?.scope==='agents'?prior.readers||[]:null
    if(previous && confirmed===undefined)return {readers:previous}
    const readers=all("SELECT id FROM connectors WHERE project_id='global' AND can_read=1").map(r=>r.id)
    if(!readers.length)reject('请先连接允许读取的 Agent，或仅自己保存。')
    // Only the owner's explicit selection may add readers. A connection
    // opened after the editor cannot join this snapshot by racing Save.
    if(confirmed!==undefined){
      if(!Array.isArray(confirmed) || !confirmed.length || new Set(confirmed).size!==confirmed.length ||
         !confirmed.every(id=>readers.includes(id)))reject('读者名单已变化，请重新打开并核对。',409)
      return {readers:[...new Set([...(previous||[]),...confirmed])]}
    }
    return {readers}
  }
  const settings = () => ({
    capturePaused:pref('capturePaused',false),
    alerts:pref('alerts',true), showText:pref('showText',false),
    fullPreview:pref('showText',false) && pref('fullPreview',false), pausedUntil:pref('pausedUntil',0),
    firstRun:pref('firstRun',true), lastProject:pref('lastProject',''),skillDiscovery:pref('skillDiscovery',true),
    quietStart:pref('quietStart',-1), quietEnd:pref('quietEnd',-1),
  })
  function newProject(name) {
    const title = line(name,80)
    const key = lower(title)
    if (get('SELECT id FROM projects WHERE name_key=?',key)) reject('已经有同名项目')
    const id = randomUUID()
    run('INSERT INTO projects VALUES(?,?,?)',id,title,key)
    return {id,name:title}
  }
  function registerScenes(names) {
    for (const name of names) run('INSERT OR IGNORE INTO scene_names VALUES(?,?)',name,lower(name))
  }
  db.exec('PRAGMA trusted_schema=OFF')
  write(() => {
    const version = get('PRAGMA user_version').user_version
    if (version>2) reject('资料库版本较新，请使用最新客户端',409)
    if (!version) {
      db.exec(schema)
      const initial = newProject('日常')
      set('lastProject',initial.id)
    }
    if (version<2) {
      db.exec(`CREATE TABLE IF NOT EXISTS inference_jobs (
        id TEXT PRIMARY KEY REFERENCES signals(id) ON DELETE CASCADE,
        connection_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE, started INTEGER
      ); PRAGMA user_version=2`)
    }
  })
  const decisions=decisionService(ctx,{pref,set,propose,chooseDocument})
  const insertCatalog = sql('INSERT OR REPLACE INTO catalog VALUES(?,?,?,?,?,?,?,?,?,?,?)')
  function index(value, action) {
    insertCatalog.run(...labelProjection(value))
    if (value.status === 'active') registerScenes(value.scenes)
    if (action !== 'submit' && action !== 'recognize') run('UPDATE signals SET shown=? WHERE id=? AND shown IS NULL',time(),value.id)
  }

  // All three reading tools use the same allow-list, including direct reads
  // by ID. Do not rank a private word first and try to redact the hit later.
  function eligible(link, requestedScene='', phrase='', lookup) {
    // An explicit granular label wins over legacy broad topic heuristics.
    const literal=JSON.parse(link.scenes).filter(s=>phrase && lower(phrase).includes(lower(s))).sort((a,b)=>b.length-a.length)
    const scene = requestedScene ? lower(line(requestedScene,48)) : lower(literal[0]||guessScene(phrase))
    const approved = new Set(JSON.parse(link.scenes).map(lower))
    const allowed = new Set()
    let task
    for (const row of sql(`SELECT i.id,i.revision,i.kind,i.project_id,c.scope,c.scenes,c.exception
      FROM catalog c JOIN items i ON c.id=i.id
      WHERE i.status='active' AND ((c.scope='project' AND i.project_id=? AND i.project_id!='global') OR c.scope='scene'
        OR (c.scope='agents' AND EXISTS (SELECT 1 FROM json_each(i.data,'$.readers') WHERE value=?)))`).all(link.project_id,link.id)) {
      const scenes = JSON.parse(row.scenes).map(lower)
      if (lookup?.kinds && !lookup.kinds.includes(row.kind)) continue
      if (matchesException(row.exception, phrase, scene) || (lookup?.intent && matchesException(row.exception,lookup.intent,scene))) continue
      if (row.scope==='scene' && !scenes.some(s => approved.has(s) && (scene ? scene===s : !phrase || lower(phrase).includes(s)))) continue
      // Only an existing reader of an individually shared record may match
      // its specific task instead of a legacy topic guessed from the query.
      let matched
      if (row.scope==='agents' && lookup && phrase && scenes.length) {
        task ??= matchTask(phrase,lookup.intent)
        const fixed=requestedScene || literal.length
        const options=scenes.filter(s=>(!fixed || s===scene) && !task.compare(s).conflict)
        if (!options.length || options.some(s=>task.excluded(row.exception,s))) continue
        matched=options.find(s=>task.compare(s).complete)
        if (!fixed && !matched) {
          // Only a label is embedded. The second pass below still requires
          // this exact revision, reader and scene to be accessible.
          for (const s of options) {
            if (!task.compare(s).semantic) continue
            if (lookup.selected===s && lookup.versions?.get(row.id)===row.revision) matched=s
            if (lookup.pool) {
              lookup.versions.set(row.id,row.revision)
              lookup.pool.set(s,task.compare(s).shared)
            }
          }
        }
        if (!scene && !matched && scenes.some(s=>task.compare(s).partial)) continue
      }
      if (row.scope!=='scene' && scene && scenes.length && !scenes.includes(scene) && !matched) continue
      if (matched) lookup.matches.set(row.id,matched)
      allowed.add(row.id)
    }
    return allowed
  }
  function authorized(token, mode) {
    if (!nonblank(token) || token.length>160) reject('连接无效',403)
    const col = mode==='hook' ? 'hook_hash':'token_hash'
    const row = get('SELECT * FROM connectors WHERE '+col+'=?',sha(token))
    if (!row || (mode==='read' && !row.can_read) || (['propose','hook'].includes(mode) && !row.can_propose)) {
      reject('连接无效或此操作未获授权',403)
    }
    return row
  }
  function connection(input) {
    // "global" marks an unbound client, never an all-project read grant.
    const auto=input.automatic===true || (input.automatic===undefined && input.projectId===undefined)
    const projectId = auto ? 'global' : project(input.projectId)
    const name = line(input.name,80)
    const scenes = input.canRead===true ? normalizeScenes(input.scenes || []) : []
    const canRead = input.canRead===true, canPropose = input.canPropose===true
    if (!canRead && !canPropose) reject('请至少选择一种连接权限')
    const token = randomBytes(32).toString('hex')
    let folder = '', hookToken = ''
    const allWorkspaces=input.allWorkspaces===true
    if (allWorkspaces) {
      if (!auto || !canPropose || input.folder || !['codex','claude','cursor','hermes','dsh'].includes(input.client))
        reject('跨项目提醒需要选择支持的 Agent 并允许提交建议')
      if(all("SELECT id FROM connectors WHERE hook_hash IS NOT NULL AND folder=''")
          .some(c=>pref('client:'+c.id,'')===input.client && pref('installed:'+c.id,null)))
        reject('这个 Agent 已开启跨项目提醒，可在管理中查看。')
      hookToken = randomBytes(32).toString('hex')
    } else if (input.folder) {
      if (!canPropose || typeof input.folder !== 'string' || !isAbsolute(input.folder) || input.folder.startsWith('\\\\')) reject('请选择本机项目文件夹，并允许提交建议')
      try {
        folder = realpathSync.native(input.folder)
        if (!statSync(folder).isDirectory()) reject('请指定文件夹')
      } catch { reject('请检查项目文件夹是否存在') }
      hookToken = randomBytes(32).toString('hex')
    }
    const id = randomUUID()
    if(input.client)set('client:'+id,line(input.client,32))
    run('INSERT INTO connectors VALUES(?,?,?,?,?,?,?,?,?,?,NULL,NULL)',id,projectId,name,sha(token),
      hookToken ? sha(hookToken) : null,folder,JSON.stringify(scenes),Number(canRead),Number(canPropose),time())
    return {id,token,hookToken,projectId:auto?'':projectId,automatic:auto,folder,allWorkspaces,scenes,canRead,canPropose,name}
  }

  function matchingRule(attrs,clean,projectId,intent) {
    if(!['preference','taste'].includes(attrs.subtype) || attrs.scenes.length!==1)return
    // “补充一点，经典文章不再限年份” adds an exception, even though it
    // contains a negation. Look for an explicit qualification first.
    if(extendRule.test(clean.body))intent='extend'
    else if(replaceRule.test(clean.body))intent='replace'
    if(intent!=='extend' && intent!=='replace')return
    const [scene]=attrs.scenes
    const rows=all("SELECT i.data FROM items i JOIN catalog c ON i.id=c.id WHERE i.status='active' AND i.project_id=? AND i.kind=? AND c.subtype=? AND c.scenes=? AND c.attachment_count=0",
      projectId,clean.kind,attrs.subtype,JSON.stringify([scene]))
    let match
    for(const row of rows){
      const prior=item(row)
      if(prior.body.length>16000)continue
      const mode=revisionMode(prior,clean,scene,intent)
      if(!mode)continue
      if(match)return // ambiguous topic; never guess which rule to overwrite
      match={prior,mode}
    }
    return match
  }
  function chooseDocument(link,job,{meta,hint,operation}) {
    const routing=link.project_id==='global'?route({...meta,body:job.body,folders:job.folders,hint}):null
    if(routing?.suggestion || routing?.reason==='ambiguous')return
    const project=routing?.id||link.project_id
    // Prefer a uniquely identified earlier rule, even if the wording of
    // its title changed. No private notes or attachments enter the request.
    const exact=matchingRule(meta,{...meta,body:job.body},project,operation)
    if(exact)return exact.prior
    // A provider might tag a later design principle as a method or note.
    // Those labels are navigation hints, not hard document boundaries.
    const rows=all(`SELECT c.id,c.title,c.scenes,c.subtype,c.preview FROM catalog c JOIN items i ON c.id=i.id
      WHERE i.status='active' AND i.project_id=? AND i.kind!='skill' AND c.attachment_count=0`,project)
    const chosen=relatedDocument(rows,meta,job.body)
    if(chosen)return item(get('SELECT data FROM items WHERE id=?',chosen.id))
  }
  function propose(link,input,session='',folders=[],hint='',judged='',intent='',documentPlan=null) {
    agentArgs(input,['kind','title','body','group','when','except','evidence','files','targetId','targetRevision','subtype','scenes'])
    if (!Object.hasOwn(subtypes,input.kind) || !nonblank(input.body)) reject('请选择内容类型并填写完整正文')
    if (input.files !== undefined) {
      if (!Array.isArray(input.files) || input.files.length > 1024) reject('请检查技能文件列表')
      for (const f of input.files) agentArgs(f,['path','content'])
    }
    let base
    if (input.targetId !== undefined || input.targetRevision !== undefined) {
      if (!nonblank(input.targetId) || !Number.isSafeInteger(input.targetRevision) || input.targetRevision<1) reject('请提供目标及版本')
      const row = get(`SELECT i.data FROM items i JOIN catalog c ON c.id=i.id
        WHERE i.id=? AND i.status='active' AND i.revision=? AND i.kind=? AND
         ((i.project_id=? AND c.scope='project' AND i.project_id!='global') OR
          (c.scope='agents' AND EXISTS (SELECT 1 FROM json_each(i.data,'$.readers') WHERE value=?)))`,
        input.targetId,input.targetRevision,input.kind,link.project_id,link.id)
      if (!row || !link.can_read) reject('无法修订，请重新检索',409)
      base = item(row)
    }
    const candidate = classify(input.body)
    const subtype = input.subtype ?? base?.subtype ?? (candidate.kind===input.kind ? candidate.subtype : undefined)
    let attrs = attributes({scope:'private',kind:input.kind,subtype,
      scenes:input.scenes ?? base?.scenes ?? candidate.scenes})
    const clean = fields({...input,source:link.label,evidence:input.evidence ?? ''},base)
    const visible=[clean.body,clean.title,clean.group,clean.when,clean.except,...attrs.scenes,...clean.files.flatMap(f=>[f.path,f.content])]
    if ([...visible,clean.evidence].some(value=>sensitive(value) || declinesRecording(value))) reject('建议含敏感内容或明确拒绝记录的表达')
    const self = visible.map(personalSignal).find(Boolean)
    if (self && !personal(attrs.subtype)) {
      if (base || clean.files.length) reject('请分开提交个人自述和项目资料')
      clean.kind='judgment'
      attrs={scope:'private',subtype:self,scenes:[]}
    }
    // Tied to the original submission, not the owner's edits or decisions.
    const auto=link.project_id==='global'
    const routing=auto&&!base?route({...attrs,body:judged||(session?clean.body:clean.title+'\n'+clean.body),folders,hint}):null
    const projectId=routing?.id||base?.projectId||link.project_id
    const fingerprint = judged?sha(JSON.stringify(['judged',link.id,folders,judged])):sha(JSON.stringify([link.id,auto?[projectId,routing?.suggestion]:link.project_id,clean.kind,clean.title.trim(),
      clean.body.trim(),clean.group,clean.when,clean.except,attrs,clean.files,
      input.targetId,input.targetRevision,...(clean.evidence?[clean.evidence]:[])]))
    const immediate=!!session && explicitReminder(clean.evidence)
    let prior = get('SELECT s.id,i.status,i.paired_id FROM signals s JOIN items i ON i.id=s.id WHERE s.fingerprint=?',fingerprint)
    // Only the owner's internal, post-decision path can link private rules.
    // Agent proposals still require the explicit read grant checked above.
    // An explicit repeat after a confirmed replacement may ask to go back.
    let revision=!documentPlan && judged && !base && !routing?.suggestion && routing?.reason!=='ambiguous'
      ? matchingRule(attrs,clean,projectId,immediate && prior?.paired_id?'replace':intent) : null
    const draft=documentPlan?.revision
    if(judged && draft && !base && !routing?.suggestion && routing?.reason!=='ambiguous'){
      const row=get("SELECT data FROM items WHERE id=? AND status='active' AND project_id=? AND revision=? AND kind!='skill'",
        draft.id,projectId,draft.revision)
      if(row){
        const doc=item(row)
        if(doc.body!==draft.body && (!personalSignal(draft.body)||personal(doc.subtype))){
          revision={prior:doc,mode:'document'}
          clean.kind=doc.kind
          clean.title=doc.title
          clean.body=draft.body
          attrs={...attrs,subtype:doc.subtype,scenes:doc.scenes.length?doc.scenes:attrs.scenes}
        }
      }
    }
    if(prior && ((immediate && prior.status==='archived' && !prior.paired_id) ||
       (revision && (immediate || replaceRule.test(judged)) && [prior.id,prior.paired_id].includes(revision.prior.id)
        && revision.prior.evidence!==judged))){
      // Leave the old archive and every revision intact. A fresh, explicit
      // request starts a new review, never an implicit restore or approval.
      run('UPDATE signals SET fingerprint=? WHERE id=?',sha(fingerprint+prior.id),prior.id)
      prior=null
    }
    if (prior) {
      // Only a fresh explicit request can resurface an unreviewed pending item.
      if(immediate)run("UPDATE signals SET shown=NULL,due=?,session=? WHERE id=? AND shown<=? AND EXISTS (SELECT 1 FROM items WHERE id=? AND status='pending' AND revision=1)",
        time()+250,session,prior.id,time()-60000,prior.id)
      return {id:prior.id,status:'received',duplicate:true}
    }
    if(documentPlan?.markdown && judged && !revision && !personal(attrs.subtype))clean.body=documentPlan.markdown
    if(revision){
      const {prior,mode}=revision
      clean.group=prior.group
      clean.when=prior.when
      clean.except=prior.except
      if(mode==='extend')clean.body=prior.body+'\n'+clean.body
    }
    const pending = save({...clean,...attrs,projectId,status:'pending',
      targetId:revision?.prior.id??input.targetId,targetRevision:revision?.prior.revision??input.targetRevision,externalKey:fingerprint},true)
    if(routing && !revision)set('route:'+pending.id,routing)
    if(judged)set('judged:'+pending.id,true)
    if(revision?.mode==='document')set('document:'+pending.id,{title:input.title,kind:input.kind,subtype:input.subtype,scenes:input.scenes})
    const due = time() + (judged?0:immediate?250:session?45000:2500)
    run('INSERT INTO signals VALUES(?,?,?,NULL,?)',pending.id,fingerprint,due,session||null)
    if (session && !judged && !link.localSession && !personal(attrs.subtype) && modelAllowed(clean.body,true)) {
      run('INSERT INTO inference_jobs VALUES(?,?,NULL)',pending.id,link.id)
    }
    return {id:pending.id,revision:pending.revision,status:'pending'}
  }

  function bind(token, resolver) {
    const link = write(() => {
      const grant = authorized(token)
      run('UPDATE connectors SET last_seen=? WHERE id=?',time(),grant.id)
      return grant
    })
    function visibleSkill(grant,id,scene) {
      if (!nonblank(id) || id.length>128) reject('请提供技能标识')
      const row = eligible(grant,scene).has(id) && get("SELECT data FROM items WHERE id=? AND kind='skill'",id)
      if (!row) reject('此技能不可用',404)
      return item(row)
    }
    const safe = value => {
      const info = {...summary(value),scenes:value.scenes,subtype:value.subtype}
      if (value.scope!=='project') info.projectId = value.scope
      return info
    }
    function search(args,options={}) {
      return read(() => {
        agentArgs(args,['query','kinds','limit','scene','intent'])
        const grant = authorized(token,'read')
        if (typeof args.query !== 'string' || args.query.length>32000) reject('请填写任务关键词')
        const intent=args.intent===undefined?'':line(args.intent,96)
        if(declinesContext(args.query) || declinesContext(intent))return []
        const tasks = new Map()
        const ids = [...eligible(grant,args.scene,args.query,{...options,matches:tasks,intent,
          kinds:Array.isArray(args.kinds)?args.kinds:undefined})]
        const request = {...args,projectId:grant.project_id}
        let hits = ctx.recall(request,true,ids)
        if (tasks.size && args.query.trim()) {
          options.exact=true
          // Expanding the query must not introduce matches in other scopes.
          const labels = [...new Set(tasks.values())].join(' ')
          const query = (labels+' '+args.query).slice(0,32000)
          const ranked = ctx.recall({...request,query,limit:50},true,[...tasks.keys()])
          const specific = contextOrder(ranked)
          const seen = new Set(specific.map(hit=>hit.id))
          hits = [...specific,...hits.filter(hit=>!seen.has(hit.id))].slice(0,args.limit??6)
        }
        return hits.map(result => {
          const meta = get('SELECT scope,scenes,subtype FROM catalog WHERE id=?',result.id)
          return {...result,projectId:meta.scope==='project'?result.projectId:meta.scope,subtype:meta.subtype,scenes:JSON.parse(meta.scenes)}
        })
      })
    }
    function recall(args){
      const options={pool:new Map(),versions:new Map()}
      const hits=search(args,options)
      if(!resolver || options.exact || !options.pool.size || args.scene ||
         args.query.trim().length<4 || args.query.length>512 || !resolver.available)return hits
      // No database transaction is held while the offline worker runs.
      // Re-read even on timeout, and never return a pre-await body.
      const request=structuredClone(args)
      return Promise.resolve().then(()=>resolver.resolve(request.query,options.pool))
        .catch(()=>null).then(selected=>search(request,{selected,versions:options.versions}))
    }
    return {
      permissions:{read:!!link.can_read,propose:!!link.can_propose,scenes:JSON.parse(link.scenes)},
      recall,
      listSkills: (args={}) => read(() => {
        agentArgs(args,['scene'])
        const grant = authorized(token,'read')
        const ids = [...eligible(grant,args.scene)]
        return all(`SELECT data FROM items WHERE kind='skill' AND id IN (SELECT value FROM json_each(?))
          ORDER BY updated DESC`,JSON.stringify(ids)).map(raw => {
          const v = item(raw)
          return {...safe(v),files:['SKILL.md',...v.files.map(f=>f.path)]}
        })
      }),
      readSkill: args => read(() => {
        agentArgs(args,['id','path','scene'])
        const grant = authorized(token,'read')
        const v = visibleSkill(grant,args.id,args.scene)
        const name = args.path ?? 'SKILL.md'
        if (!nonblank(name) || name.length>512) reject('请检查文件名')
        const content = name==='SKILL.md' ? v.body : v.files.find(f=>f.path===name.normalize('NFC'))?.content
        if (content===undefined) reject('此文件不可用',404)
        return {id:v.id,revision:v.revision,projectId:safe(v).projectId,path:name,content}
      }),
      propose: args => write(() => propose(authorized(token,'propose'),args)),
    }
  }
  const context=semanticService(ctx,{pref,set,propose,route})
  function localDirectory(path){
    if(typeof path!=='string' || !isAbsolute(path) || /^[\\/]{2}/.test(path) ||
       (process.platform==='win32' && !/^[a-z]:[\\/]/i.test(path)))return ''
    try{
      const dir=realpathSync.native(path)
      return !/^[\\/]{2}/.test(dir) && statSync(dir).isDirectory()?dir:''
    }catch{return ''}
  }
  function capture(token, event,observe,localId) {
    return write(() => {
      if(pref('capturePaused',false) ||
        (Number.isSafeInteger(event?.observedAt) && event.observedAt<pref('captureResumedAt',0)))return false
      const link = localId?get('SELECT * FROM connectors WHERE id=?',localId):authorized(token,'hook')
      if(!link)return false
      const receipt=pref('installed:'+link.id,null)
      if(localId){
        if(!receipt?.localSession || receipt.client!=='codex' || !receipt.eventsOnly || link.can_read ||
          link.folder || !link.can_propose || link.project_id!=='global')return false
        link.localSession=true
      }else if(receipt?.localSession)return false
      // Only an explicit all-workspace grant has a hook credential without a folder.
      if ((!link.folder && link.project_id!=='global') || !['UserPromptSubmit','Stop'].includes(event.hook_event_name))return false
      const roots=event.cursorRoots
      if(roots && (link.folder || pref('client:'+link.id,'')!=='cursor' || !Array.isArray(roots) ||
        roots.length<2 || roots.length>32 || roots[0]!==event.cwd))return false
      const dirs=(roots||[event.cwd]).map(localDirectory)
      if(dirs.some(d=>!d))return false
      const cwd=dirs[0]
      const within = link.folder ? relative(link.folder,cwd) : ''
      if (isAbsolute(within) || within==='..' || within.startsWith('..'+sep)) return false
      if(link.folder){
        const client=pref('client:'+link.id,pref('installed:'+link.id,null)?.client||'')
        if(client && all("SELECT id FROM connectors WHERE hook_hash IS NOT NULL AND folder='' AND last_hook IS NOT NULL")
          .some(c=>pref('client:'+c.id,'')===client && pref('installed:'+c.id,null)))return false
      }
      if (!nonblank(event.session_id) || event.session_id.length>512) return false
      // Scoped clients can report a parent folder on Stop. Keep that legacy
      // session key while separating unrestricted projects even on reused IDs.
      const session = link.folder?sha(link.id+':'+event.session_id):
        sha(JSON.stringify([link.id,event.session_id,dirs.map(d=>process.platform==='win32'?d.toLowerCase():d).sort()]))
      const captureId=localId?event.captureId:randomUUID()
      if(observe && !localId && pref('recentEvents',false)){
        const pipe=pref('recentPipe','')
        if(pipe)observe({pipe,id:link.id,session,captureId,source:link.label,stop:event.hook_event_name==='Stop'})
      }
      if (event.hook_event_name==='Stop') {
        if(!roots && !localId)context.capture(link,session,cwd,null,false,true)
        run('UPDATE signals SET due=MIN(due,?) WHERE session=? AND shown IS NULL',time()+1200,session)
        return false
      }
      run('UPDATE connectors SET last_hook=? WHERE id=?',time(),link.id)
      const folders=link.folder?[...within.split(sep).filter(Boolean).reverse(),basename(link.folder)]:roots?[]:[basename(cwd)]
      if(decisions.capture(link,session,event.prompt,folders,captureId))return false
      const proposal = fromPrompt(event.prompt)
      if(!roots && !localId)context.capture(link,session,cwd,event.prompt,!!proposal,false,folders)
      if (!proposal) return false
      return propose(link,{...proposal,evidence:promptFragment(event.prompt)},session,folders)
    })
  }

  // A title produced from the original text can retain a detail removed
  // before sharing. Match the recorded model title, not a later manual edit.
  function tracksTitle(value) {
    return value.subtype!=='package' && (value.title===classify(value.body.slice(0,2400)).title ||
      pref('semantic:'+value.id,null)?.titleHash===sha(value.title) ||
      !!get("SELECT 1 FROM events WHERE item_id=? AND action='recognize' AND title=? LIMIT 1",value.id,value.title))
  }
  function synchronizeTitle(base,patch) {
    if (nonblank(patch.body) && patch.body!==base.body &&
        (patch.title===undefined || patch.title===base.title) && tracksTitle(base)) {
      return {...patch,title:classify(patch.body.slice(0,2400)).title}
    }
    return patch
  }
  function resolveRecord(id) {
    const row = get('SELECT * FROM items WHERE id=?',line(id,128))
    if (!row) reject('找不到这条记录，请刷新',404)
    const value = item(row)
    if(pref('judged:'+id,false))value.modelAssisted=true
    if(value.modelAssisted && !value.targetId && value.evidence && value.evidence!==value.body)
      value.organizedDraft=true
    const proof=pref('semantic:'+id,null)
    if(proof)value.evidenceCount=proof.count
    if(value.status==='pending' && !value.targetId && !personal(value.subtype)){
      const routing=pref('route:'+id,null)
      if(routing){
        value.autoProject=true
        value.projectReason=routing.reason
        value.suggestedProject=routing.suggestion||''
      }
    }
    if (tracksTitle(value)) value.titleDerived=true
    if (value.status==='pending' && get('SELECT 1 FROM events WHERE item_id=? AND action=?',id,'recognize')) value.modelAssisted=true
    if (row.undo_rev) {
      const prior = get('SELECT data FROM versions WHERE item_id=? AND revision=?',id,row.undo_rev)
      if (prior) {
        const prev = item(prior)
        value.undo = {title:prev.title,status:prev.status,scope:prev.scope,scenes:prev.scenes}
      }
    }
    if (row.paired_id) {
      const peer = get('SELECT merge_token FROM items WHERE id=?',row.paired_id)
      if (peer && peer.merge_token!==row.merge_token) delete value.undo
      value.pairedId = row.paired_id
    }
    if (value.targetId && value.status==='pending') {
      const target = get('SELECT * FROM items WHERE id=?',value.targetId)
      value.stale = !target || target.status!=='active' || target.revision!==value.targetRevision
      value.documentRevision=!!pref('document:'+value.id,false)
      if (!value.stale) {
        value.before = item(target)
        if(pref('judged:'+value.id,false)){
          value.ruleRevision=true
          // A hand-written private note is not an attributable quotation.
          if(pref('judged:'+(target.paired_id||target.id),false) && value.before.evidence){
            const first=get('SELECT data FROM versions WHERE item_id=? AND revision=1',target.paired_id||target.id)
            if(first && item(first).evidence===value.before.evidence)value.previousQuote=value.before.evidence
          }
        }
      }
    }
    return value
  }
  function modelJob(since,requestedId,automatic=false) {
    const now=time()
    if (!Number.isSafeInteger(since) || since<=0) return {}
    if(automatic || !requestedId){
      if(pref('capturePaused',false))return {}
      since=Math.max(since,pref('captureResumedAt',0))
    }
    // Only unviewed, explicitly linked hook candidates produced after opt-in.
    const row=get(`SELECT i.data FROM inference_jobs j JOIN items i ON i.id=j.id JOIN signals s ON s.id=i.id
      WHERE j.started IS NULL AND i.status='pending' AND i.revision=1 AND
      ${requestedId?'i.id=?':'s.shown IS NULL'} AND i.updated>? ORDER BY i.updated DESC LIMIT 1`,
      ...(requestedId?[line(requestedId),since]:[Math.max(now-120000,since)]))
    if(!row)return {}
    const v=item(row)
    if(automatic && (!requestedId || !pref('route:'+v.id,null) || !['preference','taste','decision'].includes(v.subtype) ||
       !get('SELECT 1 FROM signals WHERE id=? AND shown IS NOT NULL AND shown>? AND session IS NOT NULL',v.id,now-15000)))return {}
    run('UPDATE inference_jobs SET started=? WHERE id=?',now,v.id)
    return modelAllowed(v.body,true) && !personal(v.subtype) ?
      {id:v.id,revision:v.revision,body:v.body,...(pref('route:'+v.id,null)?{autoProject:true}:{})} : {}
  }
  function applyModel(args) {
    const row=get(`SELECT i.* FROM items i JOIN signals s ON i.id=s.id JOIN inference_jobs j ON j.id=i.id
      WHERE i.id=? AND i.revision=1 AND (s.shown IS NULL OR ?=1) AND j.started IS NOT NULL AND i.status='pending'`,line(args.id),Number(args.requested===true))
    if(!row || args.revision!==row.revision)return {applied:false}
    const v=item(row)
    const metadata=annotation(v.body,args.result,true)
    const prior=pref('route:'+v.id,null)
    if(prior){
      const next=route({...metadata,body:v.body,prior,hint:args.result.project})
      set('route:'+v.id,next)
      v.projectId=next.id
    }
    ctx.put(row,{...v,...metadata},'recognize',{undo_rev:null})
    run('DELETE FROM inference_jobs WHERE id=?',v.id)
    return {applied:true}
  }
  function approve(value, input) {
    // A decision includes the scope the owner actually saw. It is part of
    // the same revision as the edit, so undo restores the original draft.
    if (!input.scope) reject('请选择使用范围')
    if(input.separate===true){
      const original=pref('document:'+value.id,null)
      if(!original || !value.targetId || input.scope!=='private' || !value.evidence)reject('无法单独保存这条建议')
      const {targetId,targetRevision,...single}=value
      run('DELETE FROM preferences WHERE key=?','document:'+value.id)
      return {...single,...original,body:value.evidence,scope:'private',group:'',when:'',except:''}
    }
    const patch = synchronizeTitle(value,input.changes || {})
    agentArgs(patch,['kind','subtype','scenes','title','body','group','when','except','files'])
    if (patch.kind && patch.kind!==value.kind && (value.files.length || value.targetId)) reject('此建议无法更改类型')
    const previous=value.targetId?item(get('SELECT data FROM items WHERE id=?',value.targetId)):null
    const attrs=attributes({...patch,scope:input.scope,...recipients(input.scope,previous,input.confirmedReaders??undefined)},value)
    attrs.scenes=decisions.canonical(attrs.scenes)
    let projectId=value.projectId
    if(input.projectId && input.projectId!==projectId){
      const routing=pref('route:'+value.id,null)
      if(!routing || value.targetId || personal(attrs.subtype))reject('此建议不能更换项目')
      if(input.projectId==='@new' && routing.suggestion){
        const name=routing.suggestion
        projectId=(get('SELECT id FROM projects WHERE name_key=?',lower(name))||newProject(name)).id
      }else projectId=project(input.projectId)
    }
    return {...value,...fields(patch,value),...attrs,projectId}
  }
  function saveOwner(input) {
    agentArgs(input,['id','revision','projectId','kind','subtype','scenes','scope','title','body','when','except','group','files','evidence','original','confirmedReaders'])
    if (!input.scope) reject('请选择使用范围')
    if (input.id) {
      const row = current(input.id,input.revision)
      if (row.status!=='active') reject('此记录已变化，请重新打开',409)
      const prior=item(row)
      return save({...synchronizeTitle(prior,input),...recipients(input.scope,prior,input.confirmedReaders)})
    }
    const projectId = project(input.projectId)
    return save({...input,projectId,source:'本人',...recipients(input.scope,null,input.confirmedReaders)})
  }
  function fullDecision(input) {
    const row = current(input.id,input.revision)
    if (row.paired_id && row.status==='archived') reject('请从原条目撤销这次修改')
    if (input.action==='delete') {
      if (row.status!=='archived' || input.confirm!==true) reject('请先归档并确认删除')
      run('DELETE FROM preferences WHERE key=?','route:'+row.id)
      run('DELETE FROM preferences WHERE key=?','judged:'+row.id)
      run('DELETE FROM preferences WHERE key=?','document:'+row.id)
      run('DELETE FROM preferences WHERE key=?','semantic:'+row.id)
      const copies=pref('skillCopies',{})
      for(const [key,copy] of Object.entries(copies))if(copy.id===row.id)delete copies[key]
      set('skillCopies',copies)
      if (get(`SELECT id FROM catalog WHERE target_id=? AND id IN (SELECT id FROM items WHERE status='pending')`,row.id)) {
        reject('此条目还有待确认的修订，请先处理')
      }
      run(`DELETE FROM preferences WHERE key IN (SELECT 'document:'||id FROM catalog WHERE target_id=?)`,row.id)
      run(`DELETE FROM items WHERE id IN (SELECT id FROM catalog WHERE target_id=?) AND status='archived'`,row.id)
    }
    return decide(input)
  }

  function list(input) {
    const where = ['(i.status!=? OR i.paired_id IS NULL)'], args = ['archived']
    if (input.status) { where.push('i.status=?'); args.push(input.status) }
    if (input.kind) { where.push('i.kind=?'); args.push(input.kind) }
    if (input.personalOnly===true) { where.push('c.subtype IN (SELECT value FROM json_each(?))'); args.push(JSON.stringify(personalTypes)) }
    if (input.projectId) {
      where.push('i.project_id=? AND c.subtype NOT IN (SELECT value FROM json_each(?))')
      args.push(project(input.projectId),JSON.stringify(personalTypes))
    }
    if (input.scene) {
      where.push('EXISTS (SELECT 1 FROM json_each(c.scenes) WHERE lower(value)=lower(?))')
      args.push(line(input.scene,48))
    }
    if (input.subtype) { where.push('c.subtype=?'); args.push(input.subtype) }
    if (input.scope) { where.push('c.scope=?'); args.push(input.scope) }
    if (input.query?.trim()) {
      where.push(`instr(lower(c.title||char(10)||c.section||char(10)||c.scenes||char(10)||c.source||char(10)||
        json_extract(i.data,'$.body')||char(10)||json_extract(i.data,'$.when')||char(10)||json_extract(i.data,'$.evidence')||char(10)||
        coalesce((SELECT group_concat(json_extract(value,'$.text'),char(10)) FROM json_each(i.data,'$.sources')),'')),lower(?))>0`)
      args.push(line(input.query,300))
    }
    const suffix = ' FROM items i JOIN catalog c ON i.id=c.id WHERE '+where.join(' AND ')
    const count = get('SELECT count(*) AS n'+suffix,...args).n
    const offset = Number.isSafeInteger(input.offset) ? Math.max(0,input.offset) : 0
    const limit = Number.isSafeInteger(input.limit) && input.limit>0 ? Math.min(60,input.limit) : 60
    const rows = all(`SELECT c.id,c.title,c.preview,c.subtype,c.scenes,c.source,c.scope,c.section AS "group",
      c.attachment_count AS fileCount,c.target_id AS targetId,i.project_id AS projectId,
      i.revision,i.kind,i.status,i.updated AS updatedAt`+suffix+' ORDER BY i.updated DESC,i.rowid DESC LIMIT ? OFFSET ?',...args,limit,offset)
    return {count,items:rows.map(row=>({...row,scenes:JSON.parse(row.scenes),
      ...(row.status==='pending' && row.revision===1 && get('SELECT 1 FROM inference_jobs WHERE id=? AND started IS NULL',row.id)?{organize:true}:{})}))}
  }
  function state() {
    const tally = Object.fromEntries(all(`SELECT CASE WHEN status='active' THEN kind ELSE status END AS tag,count(*) AS n
      FROM items WHERE status<>'archived' OR paired_id IS NULL GROUP BY tag`).map(row=>[row.tag,row.n]))
    return {settings:settings(),projects:localProjects(ctx),scenes:decisions.names(),
      subtypes,personalTypes,tally,links:all(`SELECT id,project_id AS projectId,label AS name,folder,scenes,
        hook_hash IS NOT NULL AS discovery,can_read AS canRead,can_propose AS canPropose,created,last_seen AS lastSeen,last_hook AS lastHook FROM connectors ORDER BY created DESC`)
        .map(row=>{
          const receipt=pref('installed:'+row.id,null)
          const automatic=row.projectId==='global'
          return {...row,automatic,projectId:automatic?'':row.projectId,installed:!!receipt,
            discovery:!!row.discovery,allWorkspaces:!!row.discovery&&!row.folder,eventsOnly:!!receipt?.eventsOnly,
            localSession:!!receipt?.localSession,
            updateReminder:!!receipt?.eventsOnly && !receipt.localSession && receipt.runtime!==reminderRuntime,
            client:receipt?.client??pref('client:'+row.id,receipt?'codex':''),
            scenes:JSON.parse(row.scenes),canRead:!!row.canRead,canPropose:!!row.canPropose}
        })}
  }

  function changeSettings(input) {
    const current = settings()
    for (const [key,value] of Object.entries(input)) {
      if (key==='capturePaused' || !Object.hasOwn(current,key) || typeof current[key]!==typeof value) reject('请检查设置项')
      if (key==='lastProject') project(value)
      if (key==='pausedUntil' && (!Number.isSafeInteger(value) || value<0)) reject('暂停时间无效')
      if (key.startsWith('quiet') && (!Number.isInteger(value) || value < -1 || value>23)) reject('免打扰时间无效')
      set(key,value)
    }
    // A previous opt-in to short previews must never reveal personal text.
    if(input.showText===false)set('fullPreview',false)
    return settings()
  }
  function mayNotify(now) {
    const {capturePaused,pausedUntil,alerts,quietStart:a,quietEnd:b} = settings()
    const hour = new Date(now).getHours()
    const quiet = a>=0 && b>=0 && (a>b ? hour>=a || hour<b : hour>=a && hour<b)
    return !capturePaused && alerts && !quiet && pausedUntil<=now && pref('nextAlert',0)<=now
  }
  // Keep directory enumeration outside write transactions. Only hashes of
  // seen versions are retained. Full reminders may use skill names, not paths.
  function localSkills(){
    if(!settings().skillDiscovery)return {found:[],partial:false}
    const roots=all("SELECT DISTINCT folder FROM connectors WHERE folder!=''").map(r=>r.folder)
    return scanSkills(dir,roots)
  }
  function discoverSkills(args){
    if(args.notify && pref('capturePaused',false))return {count:0}
    const {found,partial}=localSkills()
    return write(()=>{
      const seen=new Set(pref('skillNotified',[]))
      const copies=pref('skillCopies',{})
      const skills=found.filter(f=>copies[f.id]?.stamp!==f.stamp)
        .map(f=>({...f,updated:!!copies[f.id]}))
      const fresh=skills.filter(f=>!seen.has(f.stamp))
      let count=0
      if(fresh.length && (args.viewed===true || (args.notify===true && mayNotify(time())))){
        if(!args.viewed){
          count=fresh.length
          set('nextAlert',time()+60000)
        }
        set('skillNotified',[...new Set([...seen,...fresh.map(f=>f.stamp)])].slice(-4096))
      }
      if(!args.notify)return {skills,partial}
      return count && settings().fullPreview
        ? {count,fullPreview:true,preview:fresh.map(f=>f.name).join('\n')}
        : {count}
    })
  }
  function importSkill(args){
    if(args.confirm!==true)reject('请先查看并确认导入技能')
    const skill=localSkills().found.find(f=>f.id===args.id && f.stamp===args.stamp)
    if(!skill || !matchesPreview(skill,args.body))reject('技能文件已变化，请刷新后重新查看。')
    return write(()=>{
      const copies=pref('skillCopies',{})
      if(copies[skill.id]?.stamp===skill.stamp)reject('这份技能已经导入，请刷新。')
      const projectId=get("SELECT id FROM projects WHERE id!='global' ORDER BY rowid LIMIT 1").id
      const files=args.files||[]
      const duplicate=all("SELECT data FROM items WHERE kind='skill' AND status='active' AND json_extract(data,'$.body')=?",args.body)
        .map(item).find(v=>v.subtype==='package' && JSON.stringify(v.files)===JSON.stringify(files))
      const value=duplicate || save({projectId,title:args.title,body:args.body,kind:'skill',subtype:'package',
        source:skill.source,files,scenes:decisions.canonical(normalizeScenes(args.scenes||[])),scope:'private'})
      copies[skill.id]={stamp:skill.stamp,id:value.id}
      set('skillCopies',copies)
      return {id:value.id,duplicate:!!duplicate}
    })
  }
  function rankInputs(allow){
    const now=time()
    if(!allow || !mayNotify(now))return {items:[]}
    const items=all(`SELECT i.data FROM signals s JOIN items i ON i.id=s.id
      WHERE s.shown IS NULL AND s.session IS NOT NULL AND s.due<=? AND i.status='pending'
      ORDER BY i.updated DESC`,now).map(item)
      .filter(v=>['preference','taste','decision'].includes(v.subtype) && v.body.length<=1400 &&
        !explicitReminder(v.evidence) && !pref('judged:'+v.id,false))
      .map(({id,body})=>({id,body}))
    return {items}
  }
  // The desktop acknowledges a batch only after WPF renders the popup.
  // Losing the in-memory ticket (including on restart) leaves it eligible.
  let delivery
  function delivered(ticket){
    if(!delivery || ticket!==delivery.ticket)return {ok:false}
    const now=time()
    const sent=delivery.multi?context.markShown(delivery.multi):
      run("UPDATE signals SET shown=? WHERE shown IS NULL AND id IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM items WHERE id=signals.id AND status='pending')",
          now,JSON.stringify(delivery.ids)).changes>0
    delivery=null
    if(sent)set('nextAlert',now+60000)
    return {ok:sent}
  }
  function offer(result,alert,ids,confirmDelivery){
    const ticket=randomUUID()
    delivery={ticket,ids,multi:alert.multi?alert.id:null}
    if(confirmDelivery)result.delivery=ticket
    else delivered(ticket)
    return {...result,alert}
  }
  function tick(allowAlert,{ranks=[],ranked=false,since=0,confirmDelivery=false}={}) {
    const now = time()
    const version = get('PRAGMA data_version').data_version
    const pending = get("SELECT count(*) AS n FROM items WHERE status='pending'").n
    const result = {version,pending}
    const ready=context.ready()
    if(ready)result.ready=ready
    if ((!pending && !ready) || !allowAlert) return result
    if (!mayNotify(now)) return result
    const priorities=new Map(ranks.map(r=>[r.id,r.priority]))
    const needsRanking=new Set(ranked?rankInputs(true).items.map(v=>v.id):[])
    for(const id of needsRanking)if(priorities.get(id)===0)
      run('UPDATE signals SET shown=? WHERE id=? AND shown IS NULL',now,id)
    const {showText,fullPreview}=settings()
    // At most one grouped nudge per minute, including after a restart.
    const waiting = all(`SELECT s.id,i.revision,c.title,c.preview,c.source,c.scenes,c.subtype,i.kind,
      c.attachment_count AS fileCount,c.target_id AS targetId,i.project_id AS projectId
      FROM signals s JOIN items i ON s.id=i.id JOIN catalog c ON c.id=s.id
      WHERE s.shown IS NULL AND i.status='pending' AND s.due<=?
      AND NOT EXISTS (SELECT 1 FROM inference_jobs j WHERE j.id=s.id AND j.started>?)
      ORDER BY i.updated DESC`,now,now-modelGraceMs)
      .filter(row=>!needsRanking.has(row.id) || priorities.has(row.id))
      .sort((a,b)=>(priorities.get(b.id)??100)-(priorities.get(a.id)??100))
    if (!waiting.length) {
      const multi=context.ready(true,fullPreview)
      if(multi)return offer(result,multi,[],confirmDelivery)
      // One earlier wake-up for a known deadline. Leave the idle timer alone.
      const next=get(`SELECT min(s.due) AS due FROM signals s JOIN items i ON i.id=s.id
        WHERE s.shown IS NULL AND i.status='pending' AND s.due>?`,now).due
      if(next!=null)result.nextDue=next
      return result
    }
    // Read only the suggested bodies, never evidence, files, or prior
    // versions. Oversized batches leave the rest queued for the next alert.
    const bodies=[]
    if(fullPreview){
      let length=0
      for(const row of waiting){
        const {body}=get("SELECT json_extract(data,'$.body') AS body FROM items WHERE id=?",row.id)
        if(bodies.length && length+body.length>2097152)break
        bodies.push(body)
        length+=body.length
      }
      waiting.length=bodies.length
    }
    const first = waiting[0]
    const organize=waiting.length===1 && since>0 && !!get(`SELECT 1 FROM inference_jobs j JOIN items i ON i.id=j.id
      WHERE j.id=? AND j.started IS NULL AND i.revision=1 AND i.updated>?`,first.id,since)
    const short = !organize && showText && !personal(first.subtype) && waiting.length===1 && !pref('semantic:'+first.id,null)
    const show = short || (fullPreview && waiting.length===1)
    const quick = short && !first.targetId && !first.fileCount && first.preview.length<=112 && !/[\r\n]/u.test(first.preview)
    const record = quick ? item(get('SELECT data FROM items WHERE id=?',first.id)) : null
    const autoRoute=organize && ['preference','taste','decision'].includes(first.subtype) && !!pref('route:'+first.id,null)
    const alert = { ...(organize?{organize:true}:{}),...(autoRoute?{autoRoute:true}:{}),id:first.id,revision:first.revision,kind:first.kind,subtype:first.subtype,
      count:waiting.length,canSave:!!record && !pref('judged:'+first.id,false) && !pref('route:'+first.id,null)?.suggestion && !record.when && !record.except && !record.group && record.body===first.preview,
      title:show ? first.title.slice(0,90):'',preview:show ? first.preview:'', scenes:show ? JSON.parse(first.scenes):[] }
    if(fullPreview){
      alert.fullPreview=true
      alert.preview=bodies.length===1?bodies[0]:bodies.map((body,i)=>(i+1)+'. '+body).join('\n\n')
    }
    return offer(result,alert,waiting.map(row=>row.id),confirmDelivery)
  }
  const vault=backupService(ctx,{attributes,index,newProject,line})
  function owner(op, args={}) {
    switch (op) {
      case 'backup': return vault.backup(args)
      case 'inspect': return vault.inspect(args)
      case 'recover': return vault.restore(args)
      case 'state': return read(state)
      case 'recentEvents': return read(()=>({enabled:pref('recentEvents',false)}))
      case 'recentToggle': return write(()=>{
        if(args.confirm!==true || typeof args.enabled!=='boolean')reject('请确认是否暂存上一条')
        set('recentEvents',args.enabled)
        return {}
      })
      case 'recentPipe': return write(()=>{set('recentPipe',args.pipe);return {}})
      case 'list': return read(()=>list(args))
      case 'detail': return read(()=>resolveRecord(args.id))
      case 'open': return write(()=>{
        const value=resolveRecord(args.id)
        if(value.status==='pending')run('UPDATE signals SET shown=? WHERE id=? AND shown IS NULL',time(),value.id)
        return value
      })
      case 'history': return read(()=>{
        current(args.id,args.revision)
        const before = Number.isSafeInteger(args.before) ? args.before : args.revision
        return all(`SELECT revision,json_extract(data,'$.title') AS title,json_extract(data,'$.updatedAt') AS updatedAt,
          json_extract(data,'$.status') AS status,json_extract(data,'$.scope') AS scope
          FROM versions WHERE item_id=? AND revision<? ORDER BY revision DESC LIMIT 60`,args.id,before)
      })
      case 'version': return read(()=>{
        const row = get('SELECT data FROM versions WHERE item_id=? AND revision=?',line(args.id),args.revision)
        if (!row) reject('版本不存在')
        return item(row)
      })
      case 'discoverSkills': return discoverSkills(args)
      case 'importSkill': return importSkill(args)
      case 'save': return write(()=>saveOwner(args.scenes?{...args,scenes:decisions.canonical(normalizeScenes(args.scenes))}:args))
      case 'decide': return write(()=>fullDecision(args))
      case 'classify': return classify(typeof args.body==='string' ? args.body.slice(0,2400) : '')
      case 'modelAllowed': return {allowed:modelAllowed(args.body)}
      case 'sceneChoices': return read(()=>({names:decisions.choices(args.body)}))
      case 'scenePool': return read(()=>decisions.pool(args.body))
      case 'pauseCapture': return write(()=>{
        if(typeof args.paused!=='boolean')reject('请确认是否暂停采集与发送')
        if(args.paused){
          // Paused time must never become a backlog when the owner resumes.
          context.configure(0)
          delivery=null
        }
        return decisions.pause(args.paused)
      })
      case 'decisionStatus': return read(()=>decisions.status(args.id))
      case 'cancelDecision': return write(()=>decisions.cancel(args.id))
      case 'judgeMode': return write(()=>decisions.configure(args.since,args.closing===true,args.documents===true))
      case 'decisionInput': return write(()=>decisions.claim(args.since))
      case 'decisionResult': return write(()=>decisions.select(args))
      case 'documentContext': return write(()=>decisions.documentContext(args))
      case 'finishOrganization': return write(()=>decisions.finish(args))
      case 'modelResult': return read(()=>{
        const meta=annotation(args.body,args.result)
        return {...meta,scenes:decisions.canonical(meta.scenes)}
      })
      case 'recentDraft': {
        const {body,reply,result}=args
        if(!nonblank(body) || body.length>64000 || sensitive(body) || declinesRecording(body))reject('请先移除敏感信息或不希望保留的内容。')
        const value=result?annotation(body,result):classify(body)
        if(result && (!nonblank(result.body) || result.body.length>2400 || !modelAllowed(result.body)))
          reject('整理结果缺少有效正文，请重试或直接编辑。')
        if(reply && !['note','reference','method'].includes(value.subtype)){
          value.kind='memory';value.subtype='note';value.scenes=[]
        }
        return {...value,scenes:decisions.canonical(value.scenes),body:result?result.body.trim():body,scope:'private',fromRecent:true,
          original:result?body:'',fromReply:!!reply}
      }
      case 'modelJob': return write(()=>modelJob(args.since,args.id,args.automatic===true))
      case 'rankInputs': return read(()=>rankInputs(args.allowAlert))
      case 'semanticMode': return write(()=>context.configure(pref('capturePaused',false)?0:args.since))
      case 'semanticJob': return write(()=>pref('capturePaused',false)?{}:context.claim(args.since,args.local))
      case 'semanticHold': return write(()=>context.hold(args))
      case 'semanticTake': return write(()=>context.take(args))
      case 'semanticFinish': return write(()=>context.finish(args))
      case 'modelApply': return write(()=>applyModel(args))
      case 'modelFinish': return write(()=>{
        if(args.revision===1)run('DELETE FROM inference_jobs WHERE id=? AND started IS NOT NULL',line(args.id))
        return {}
      })
      case 'settings': return write(()=>changeSettings(args))
      case 'project': return write(()=>{
        const p = newProject(args.name)
        set('lastProject',p.id)
        return p
      })
      case 'renameProject': return write(()=>{
        const id = project(args.id)
        const name = line(args.name,80)
        if (get('SELECT id FROM projects WHERE name_key=? AND id<>?',lower(name),id)) reject('已经有同名项目')
        run('UPDATE projects SET name=?,name_key=? WHERE id=?',name,lower(name),id)
        return {id,name}
      })
      case 'connect': return write(()=>connection(args))
      case 'rememberSetup': return write(()=>{set('installed:'+line(args.id),args);return {}})
      case 'setup': return read(()=>pref('installed:'+line(args.id),null))
      case 'revoke': return write(()=>{
        run('DELETE FROM preferences WHERE key=?','installed:'+line(args.id))
        run('DELETE FROM preferences WHERE key=?','client:'+line(args.id))
        return {revoked:!!run('DELETE FROM connectors WHERE id=?',line(args.id)).changes}
      })
      case 'tick': return args.allowAlert===true ? write(()=>tick(true,args)) : read(()=>tick(false))
      case 'delivered': return write(()=>delivered(args.ticket))
      case 'checked': return write(()=>{
        run('UPDATE signals SET shown=? WHERE shown IS NULL AND id=?',time(),line(args.id))
        return {}
      })
      default: reject('未知操作')
    }
  }
  return { index, approve, owner, bind, capture:(token,event,observe)=>capture(token,event,observe),
    captureLocal:(id,event)=>capture(null,event,null,id),close:ctx.close }
}
