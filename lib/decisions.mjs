// Only the desktop process can open queued snippets. Event adapters are
// short-lived, so they seal new text with a transient desktop public key.
import {generateKeyPairSync,randomUUID} from 'node:crypto'
import {seal,unseal} from './semantic.mjs'
import {personalSignal,personalTypes,promptFragment} from './classify.mjs'
import {annotation,modelAllowed} from './recognition.mjs'

const ttl=120000
const fold=s=>s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu,' ')
const compact=s=>fold(s).replace(/[\s\p{P}]/gu,'')
const pairs=s=>{
  const text=compact(s)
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

export function decisionService({db,all,get,run},{pref,set,propose}){
  let lease,secret,current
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
  function configure(since,closing=false){
    current=secret=lease=null
    if(pref('judgeLease',null)){
      run('DELETE FROM judge_queue')
      run("DELETE FROM preferences WHERE key='judgeLease'")
    }
    const enable=Number.isSafeInteger(since)&&since>0
    if(!closing && pref('judgeRequired',false)!==enable)set('judgeRequired',enable)
    if(!enable)return {}
    db.exec('CREATE TABLE IF NOT EXISTS judge_queue (id TEXT PRIMARY KEY,connection TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,session TEXT NOT NULL,at INTEGER NOT NULL,payload BLOB NOT NULL)')
    const keys=generateKeyPairSync('rsa',{modulusLength:2048})
    secret=keys.privateKey
    lease={since,until:Date.now()+90000,pem:keys.publicKey.export({format:'pem',type:'spki'})}
    set('judgeLease',lease)
    return {}
  }
  function capture(link,session,raw,folders){
    const mode=pref('judgeLease',null),now=Date.now()
    if(!mode || now>=mode.until || now<mode.since)return pref('judgeRequired',false)
    const body=eligibleSnippet(raw)
    if(body){
      const id=randomUUID()
      const payload=seal(JSON.stringify({body,folders}),mode.pem,session+link.id+id)
      run('INSERT INTO judge_queue VALUES(?,?,?,?,?)',id,link.id,session,now,payload)
      run('DELETE FROM judge_queue WHERE rowid NOT IN (SELECT rowid FROM judge_queue ORDER BY rowid DESC LIMIT 20)')
    }
    return true
  }
  function claim(since){
    if(!lease||lease.since!==since)return {}
    const now=Date.now()
    if(now>lease.until-60000){lease.until=now+90000;set('judgeLease',lease)}
    run('DELETE FROM judge_queue WHERE at<?',now-ttl)
    if(current && now-current.sent<35000)return {}
    current=null
    const row=get('SELECT *,session AS workspace FROM judge_queue ORDER BY rowid LIMIT 1')
    if(!row)return {}
    run('DELETE FROM judge_queue WHERE id=?',row.id)
    let message
    try{message=JSON.parse(unseal(row,secret))}catch{return {}}
    if(!eligibleSnippet(message.body))return {}
    current={...message,id:row.id,session:row.session,connection:row.connection,sent:now}
    if(!active(current)){current=null;return {}}
    return {id:row.id,body:message.body}
  }
  const active=job=>!!get('SELECT id FROM connectors WHERE id=? AND can_propose=1 AND hook_hash IS NOT NULL',job.connection)
  function select({id,result}){
    if(!current || current.id!==id || current.selected)return {}
    const job=current
    current=null
    // The connection or the desktop lease can change during either request.
    const now=Date.now()
    if(!result || !lease || now>=lease.until || now-job.sent>=35000 ||
       !active(job) || !retentionChoice(result))return {}
    const names=choices(job.body)
    current={...job,selected:true,sent:now}
    return {id,body:job.body,names}
  }
  function finish({id,result}){
    if(!current||current.id!==id)return {}
    const job=current
    current=null
    if(!job.selected||Date.now()-job.sent>=35000||!result)return {applied:false}
    const link=get('SELECT * FROM connectors WHERE id=? AND can_propose=1 AND hook_hash IS NOT NULL',job.connection)
    if(!link)return {}
    const {scenes,project}=result
    if(typeof result.title!=='string'||restricted(result.title)||
       !Array.isArray(scenes)||scenes.length>1||scenes.some(s=>!safeLabel(s)||restricted(s)))throw new Error('invalid model decision')
    const meta=annotation(job.body,result)
    if(meta.subtype==='package' || (!personalSignal(job.body) && personalSignal(result.title)))throw new Error('invalid personal claim')
    const handled=personalTypes.includes(meta.subtype)
    meta.scenes=handled?[]:canonical(scenes)
    // A project hint must be present in the actual input, never just in
    // the paraphrase. Never return model authority over scope or source.
    const hint=!handled&&typeof project==='string' && project && !restricted(project) && job.body.includes(project)?project:''
    // Preserve the user's own conditions, even if the provider paraphrases
    // or returns an incomplete quote. Only an explicitly edited draft may
    // replace the evidence with a new formulation.
    const pending=propose(link,{...meta,body:job.body,evidence:job.body},job.session,job.folders,hint,job.body)
    return {applied:!!pending,id:pending?.id}
  }
  return {configure,capture,claim,select,finish,names,choices,canonical,pool}
}
