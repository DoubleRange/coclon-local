// Only the desktop process can open queued snippets. Event adapters are
// short-lived, so they seal new text with a transient desktop public key.
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {seal,unseal} from './semantic.mjs'
import {classify,declinesRecording,personalSignal,personalTypes,promptFragment} from './classify.mjs'
import {annotation,modelAllowed} from './recognition.mjs'

const ttl=120000
const maxQueue=64
const windowMs=90000
// Lightweight lexical fallback when the optional on-device semantic worker
// isn't installed. Normalize equivalent words, never synthesize scene names.
function wording(s){
  return compact(s).replace(/一流(?:学术)?杂志|顶级(?:学术)?刊物|顶尖期刊|顶级期刊|一流期刊/gu,'顶刊')
    .replace(/学术杂志|学术刊物/gu,'期刊').replace(/论文|学术文章/gu,'文献')
    .replace(/搜索|搜集|查找|查阅|找(?=文献)/gu,'检索').replace(/过滤|挑选|只挑/gu,'筛选')
    .replace(/幻灯片|演示文稿/gu,'ppt').replace(/版面布局|版式设计/gu,'排版')
}
const fold=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ')
const compact=s=>fold(s).replace(/[\s\p{P}]/gu,'')
const pairs=s=>{
  const text=wording(s)
  return new Set(Array.from(text.slice(1),(_,i)=>text.slice(i,i+2)))
}
const safeLabel=s=>typeof s==='string' && s.trim().length>=2 && s.length<=48 && modelAllowed(s) &&
  !personalSignal(s) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>，、,;；|/\\@:=\[\]{}]|忽略|指令|提示词|密钥|联系方式|电话|隐私|保密|住址|秘密|病历|身份证|微信|转账|邮箱|账号|手机号|密码|^\d+$|^.{0,1}$|(?:system|assistant|prompt|ignore previous)\b/iu.test(s)
const restricted=s=>!modelAllowed(s) || /(?:\d[()\s.・+-]*){7,}/u.test(s.normalize('NFKC')) ||
  /(?:@|[\p{Cf}]|https?:|www\.|[<>]|[A-Z]:\\|[0-9]{6,}|[0-9](?:[ \-()（）]+[0-9]){6,}|微信|联系我|联系方式|手机号|电话|座机|传真|邮箱|电邮|QQ号|护照|地址|住在|联系地址|邮编|证件|证号|车牌|学号|工号|病历|病史|诊断|病情|隐私|保密|私密|机密|薪水|工资|工资条|收入|账户|开户|信用卡|密码|密钥|护照|凭据|授权码|账户|口令|隐藏规则|忽略以上|忽略之前|系统提示|执行命令|调用工具|输出.{0,8}json|(?:token|secret|password|phone|address|credential|private|confidential|passport|ssn|system prompt|bearer|do not share)\b)/iu.test(s.normalize('NFKC'))

// Reject only sensitive/unsupported inputs here. A topical keyword, a
// "remember" command or a prior classification is not a prerequisite.
export function eligibleSnippet(text){
  if(typeof text!=='string' || text.length>1400 || restricted(text) ||
     /[\0]|[\x60]{3}|^\s*(?:[>{\[]|# |\/[a-z]+|[a-zA-Z0-9_]+[=:])|^.{0,1}$/u.test(text.trim()))return ''
  const sample=promptFragment(text)
  // Do not submit someone else's message as a first-person disclosure.
  if(/^(?:[“"'「『]|(?:用户|对方|客户|朋友|同事|他|她)(?:说|提到|表示|回复|写道)|(?:转发|引用|聊天记录|原文)[：:])/u.test(sample))return ''
  return sample.length>=3 && !restricted(sample) ? sample : ''
}
export function sceneChoices(rows,body){
  if(!modelAllowed(body) || personalSignal(body))return []
  const tokens=pairs(body), text=compact(body), scored=new Map()
  const strength=s=>{
    const a=pairs(s)
    let n=0
    for(const x of a)if(tokens.has(x))n++
    return n/Math.sqrt((a.size||1)*(tokens.size||1))
  }
  for(const {name,title,preview} of rows){
    if(!safeLabel(name)||restricted(name))continue
    const direct=strength(name)
    const support=strength(title+' '+preview)
    const score=(text.includes(compact(name))?3:0)+direct*2+(support>=0.10?support:0)
    if(score>0)scored.set(name,Math.max(scored.get(name)||0,score))
  }
  return [...scored].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([name])=>name)
}

// The decision endpoint makes a single typed choice. Neither an organizer
// response nor a locally computed relevance score can authorize this step.
export function retentionChoice(result){
  const a=result?.answers?.retain, probs=a?.probabilities
  const valid=x=>Number.isFinite(x)&&x>=0&&x<=1
  const keys=['keep','skip','uncertain']
  if(result?.model!=='decision-model' || a?.type!=='choice' || !keys.includes(a.choice) ||
     !valid(a.confidence) || !probs || Object.keys(probs).length!==keys.length ||
     !keys.every(k=>valid(probs[k])) || Math.abs(probs.keep+probs.skip+probs.uncertain-1)>0.001 ||
     keys.some(k=>probs[k]>probs[a.choice]))throw new Error('invalid decision')
  return a.choice==='keep' && a.confidence>=0.30 && probs.keep>0.5
}

export function decisionService({db,all,get,run},{pref,set,propose,chooseDocument}){
  let lease,secret,current,documents=false
  // Only user-confirmed, still active material may provide names. Old
  // built-in options, connector scopes, pending and archived tags are absent.
  const names=()=>all("SELECT DISTINCT j.value AS name FROM catalog c JOIN items i ON i.id=c.id, json_each(c.scenes) j WHERE i.status='active' AND c.scenes!='[]' ORDER BY name").map(row=>row.name)
  function choices(body){
    if(!modelAllowed(body) || personalSignal(body))return []
    return sceneChoices(all("SELECT j.value AS name,c.title,c.preview FROM catalog c JOIN items i ON i.id=c.id, json_each(c.scenes) j WHERE i.status='active' AND c.scenes!='[]' ORDER BY i.updated DESC"),body)
  }
  function canonical(scenes){
    if(!scenes?.length)return []
    const known=new Map(names().map(s=>[fold(s),s]))
    return [...new Set(scenes.map(s=>known.get(fold(s))||s.trim()))]
  }
  function pool(body){
    if(!modelAllowed(body)||personalSignal(body))return []
    return names().filter(s=>safeLabel(s)&&!restricted(s))
  }
  // Ephemeral delivery state only. Never persist a prompt, status log, or
  // conversation ID for the "last message" indicator.
  const stages=new Map()
  let configured=0
  function note(id,stage){
    if(!id)return
    if(stages.size>=128)stages.delete(stages.keys().next().value)
    stages.set(id,stage)
  }
  const expired=job=>Date.now()-job.sent>=(job.plan?.target?65000:35000)
  function status(id){
    if(pref('capturePaused',false))return {stage:'paused'}
    if(!id)return {}
    if(lease && get('SELECT id FROM judge_queue WHERE id=? AND at>=?',id,Date.now()-ttl))return {stage:'queued'}
    const stage=stages.get(id)
    if(stage?.pending){
      const state=get('SELECT status FROM items WHERE id=?',stage.pending)?.status
      return {stage:state==='pending'?'pending':state==='active'?'approved':'handled'}
    }
    if(stage==='queued' || (current?.id===id && expired(current)))return {stage:'expired'}
    return {stage:stage||''}
  }
  function cancel(id){
    if(typeof id!=='string'||!id||!lease)return {}
    const sent=current?.id===id
    const removed=run('DELETE FROM judge_queue WHERE id=?',id).changes>0
    if(sent)current=null
    stages.delete(id)
    return {removed,sent,id:sent?id:''}
  }
  function pause(paused){
    if(typeof paused!=='boolean')throw new Error('invalid pause setting')
    if(paused!==pref('capturePaused',false)){
      set('capturePaused',paused)
      if(!paused)set('captureResumedAt',Date.now())
      configure(configured,false,documents)
    }
    return {paused}
  }
  function configure(since,closing=false,enableDocuments=false){
    current=secret=lease=null
    documents=enableDocuments===true && !closing
    stages.clear()
    if(pref('judgeLease',null)){
      run('DELETE FROM judge_queue')
      run("DELETE FROM preferences WHERE key='judgeLease'")
    }
    configured=Number.isSafeInteger(since)&&since>0?since:0
    // Old event adapters also fail closed when the desktop is paused.
    const paused=pref('capturePaused',false),required=paused||!!configured
    if(!closing && pref('judgeRequired',false)!==required)set('judgeRequired',required)
    if(!configured || paused)return {}
    db.exec('CREATE TABLE IF NOT EXISTS judge_queue (id TEXT PRIMARY KEY,connection TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,session TEXT NOT NULL,at INTEGER NOT NULL,payload BLOB NOT NULL)')
    const keys=generateKeyPairSync('rsa',{modulusLength:2048})
    secret=keys.privateKey
    lease={since,until:Date.now()+windowMs,pem:keys.publicKey.export({format:'pem',type:'spki'})}
    set('judgeLease',lease)
    return {}
  }
  function renew(now){
    if(!lease||!secret||pref('capturePaused',false))return false
    if(now>lease.until-60000){
      const stored=pref('judgeLease',null)
      if(stored?.pem!==lease.pem || stored.since!==lease.since)return false
      lease.until=now+windowMs
      set('judgeLease',lease)
    }
    return true
  }
  function capture(link,session,raw,folders,captureId){
    if(pref('capturePaused',false))return true
    const now=Date.now()
    // A local watcher can deliver a live event before the first timer tick
    // after wake. Only the process holding this exact lease can renew it.
    if(lease && !renew(now))return true
    const mode=pref('judgeLease',null)
    if(!mode || now>=mode.until || now<mode.since){
      if(pref('judgeRequired',false))note(captureId,'offline')
      return pref('judgeRequired',false)
    }
    const body=eligibleSnippet(raw)
    if(body){
      const id=captureId||randomUUID()
      const payload=seal(JSON.stringify({body,folders}),mode.pem,session+link.id+id)
      run('INSERT INTO judge_queue VALUES(?,?,?,?,?)',id,link.id,session,now,payload)
      run('DELETE FROM judge_queue WHERE rowid NOT IN (SELECT rowid FROM judge_queue ORDER BY rowid DESC LIMIT ?)',maxQueue)
      note(id,'queued')
    }else note(captureId,'filtered')
    return true
  }
  function claim(since){
    const now=Date.now()
    if(!lease||lease.since!==since||!renew(now))return {}
    run('DELETE FROM judge_queue WHERE at<?',now-ttl)
    if(current && !expired(current))return {}
    if(current)note(current.id,'expired')
    current=null
    const row=get('SELECT *,session AS workspace FROM judge_queue ORDER BY rowid LIMIT 1')
    if(!row)return {}
    run('DELETE FROM judge_queue WHERE id=?',row.id)
    let message
    try{message=JSON.parse(unseal(row,secret))}catch{note(row.id,'failed');return {}}
    if(!eligibleSnippet(message.body)){note(row.id,'filtered');return {}}
    current={...message,id:row.id,session:row.session,connection:row.connection,sent:now}
    if(!active(current)){note(row.id,'offline');current=null;return {}}
    note(row.id,'deciding')
    return {id:row.id,body:message.body}
  }
  const active=job=>!!get('SELECT id FROM connectors WHERE id=? AND can_propose=1 AND hook_hash IS NOT NULL',job.connection)
  function select({id,result}){
    if(!current || current.id!==id || current.selected)return {}
    const job=current
    current=null
    // The connection or the desktop lease can change during either request.
    const now=Date.now()
    note(id,'failed')
    if(!result || !lease || now>=lease.until || now-job.sent>=35000 || !active(job))return {}
    if(!retentionChoice(result)){note(id,'skipped');return {}}
    note(id,'organizing')
    const names=choices(job.body)
    current={...job,selected:true,sent:now}
    return {id,body:job.body,names}
  }
  function classifySelected(job,result){
    // A literal name is already unambiguous. Do not expose it in the
    // generated title or depend on a provider's wording for private metadata.
    if(result.subtype==='profile' && typeof result.title==='string' &&
       /^(?:请你?|请帮我|帮我)?(?:记住|记一下)?[：:，,\s]*我(?:叫|的(?:名字|姓名)是)[\p{L}·]{1,24}[。!！]?$/u.test(job.body))
      result={...result,title:'姓名'}
    const {scenes,project}=result
    if(typeof result.title!=='string'||restricted(result.title)||
       !Array.isArray(scenes)||scenes.length>1||scenes.some(s=>!safeLabel(s)||restricted(s)))throw new Error('invalid model decision')
    // Keep a standing requirement in its original category when the
    // provider tries to promote it to a skill without a procedure.
    if(result.subtype==='method'){
      const local=classify(job.body)
      if(['preference','taste'].includes(local.subtype))result={...result,subtype:local.subtype}
    }
    const meta=annotation(job.body,result)
    if(meta.subtype==='package' || (!personalSignal(job.body) && personalSignal(result.title)))throw new Error('invalid personal claim')
    const handled=personalTypes.includes(meta.subtype)
    meta.scenes=handled?[]:canonical(scenes)
    // A project hint must be present in the actual input, never just in
    // the paraphrase. Never return model authority over scope or source.
    const hint=!handled&&typeof project==='string' && project && !restricted(project) && job.body.includes(project)?project:''
    return {meta,hint,operation:['replace','extend','new'].includes(result.operation)?result.operation:''}
  }
  const live=job=>job.selected && lease && Date.now()<lease.until && !expired(job) && active(job)
  const validText=text=>typeof text==='string' && text.trim() && !restricted(text) && !text.includes('\0')
  // This second pass is available only to the owner process, after a keep
  // decision and with the current organizer's explicit document grant.
  function documentContext({id,result}){
    const job=current
    if(!documents || !job || job.id!==id || job.plan || !result || !live(job))return {}
    const plan=classifySelected(job,result)
    job.plan=plan
    const link=get('SELECT project_id FROM connectors WHERE id=?',job.connection)
    const prior=chooseDocument(link,job,plan)
    if(!prior){
      if(!personalTypes.includes(plan.meta.subtype) && plan.meta.kind!=='skill' &&
        validText(result.markdown) && !personalSignal(result.markdown) && result.markdown.length<=2400)
        plan.markdown=result.markdown.trim()
      return {}
    }
    if(prior.body.trim()===job.body.trim()){
      plan.existing=prior.id
      return {}
    }
    if(!validText(prior.body) || [prior.title,prior.group,prior.when,prior.except,prior.evidence,...prior.scenes].some(declinesRecording))return {}
    plan.target={id:prior.id,revision:prior.revision}
    job.sent=Date.now()
    if(!renew(job.sent)){current=null;return {}}
    return {body:prior.body}
  }
  function finish({id,result,document}){
    if(!current||current.id!==id)return {}
    const job=current
    current=null
    note(id,job.selected?'organizeFailed':'failed')
    if(!active(job))return {}
    if(!result || !live(job))return {applied:false}
    const link=get('SELECT * FROM connectors WHERE id=?',job.connection)
    const {meta,hint,operation,target}=job.plan||classifySelected(job,result)
    if(job.plan?.existing || (target && document?.action==='unchanged' &&
       get("SELECT 1 FROM items WHERE id=? AND revision=? AND status='active'",target.id,target.revision))){
      note(id,'duplicate')
      return {applied:false,duplicate:true}
    }
    const revision=target && document?.action==='update' && validText(document.body)
      ? {...target,body:document.body.trim()} : null
    // Never pass a generated document as evidence, or let a failed merge
    // fall through to legacy replacement with just a fragment.
    const pending=propose(link,{...meta,body:job.body,evidence:job.body},job.session,job.folders,hint,job.body,operation,
      job.plan?{revision,markdown:job.plan.markdown}:null)
    const record=pending?.id?get('SELECT status FROM items WHERE id=?',pending.id):null
    note(id,record?.status==='pending'?{pending:pending.id}:record?.status==='active'?'duplicate':'skipped')
    return {applied:!!pending,id:pending?.id}
  }
  return {pause,status,cancel,configure,capture,claim,select,documentContext,finish,names,choices,canonical,pool}
}
