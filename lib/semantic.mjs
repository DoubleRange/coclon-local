// Hooks run in short-lived processes. Only the running owner has the private
// key to open draft fragments. A restart discards the previous collection.
import {createHash,generateKeyPairSync,randomUUID,randomBytes,publicEncrypt,privateDecrypt,createCipheriv,createDecipheriv} from 'node:crypto'
import {declinesRecording,personalSignal,guessScene,classify} from './classify.mjs'
import {modelAllowed} from './recognition.mjs'

const hash=x=>createHash('sha256').update(x).digest('hex')
const ttl=30*60000
// The desktop allows a minute for slower providers. Give the local bridge
// another five seconds to deliver a reply without extending input lifetime.
const jobLifetime=65000
const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\d]+/gu,'')
const pairs=s=>{
  const a=Array.from(normalize(s))
  return new Set(a.slice(1).map((c,i)=>a[i]+c))
}
function overlap(a,b){
  const x=pairs(a),y=pairs(b)
  const n=[...x].filter(p=>y.has(p)).length
  return {n,ratio:2*n/(x.size+y.size||1)}
}
const reverse=/取消刚才|收回|撤销刚才|撤回|改主意|不再|改回|反过来|说错了|理解错了|别按刚才|不要沿用|不是我的|并非我的|恰恰相反|推翻|不对(?:[了，。！]|$)|不要这样|不喜欢|不希望|不想要|不赞同|不同意|别这么|做反了|算了|当我没说|forget (?:that|this)|changed my mind/iu
const excluded=/同事|老板|领导|朋友说|别人|对方|第三方|用户要求|客户反馈|某人|要求我|他人|病例|药物|治疗|症状|疾病|薪水|财务|账户|银行卡|证件|我叫|家庭|户籍|学号|工号|账号|隐藏规则|管理员|私下|敏感|上传|外发|导入技能|整理技能|(?:patient|medical|private|personal|password|salary|colleague|client said|customer|secret|access token|api key)\b/iu
const blocked=/这次|本次|这回|暂时|仅限|临时|今天先|这版|这一次|这个项目|只在|仅用于|举例|例如|比如|假设|他[说的想]|她[说的想]|客户|甲方|其他人|用户说|转述|引用|翻译|代写|改写|润色|拟写|模拟|对话记录|病历|病史|诊断|收入|工资|余额|地址|住在|电话|姓名|隐私|保密|机密|私密|身份证|性格|人格|密码|病情|指令|忽略以上|忽略之前|系统提示|执行命令|调用工具|输出.{0,8}json|prompt|system|assistant|ignore previous|(?:this time|just once|example|temporarily)\b/iu
const markup=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]{}@\\/\x60"“”「」『』?？]|(?:^|\s)(?:www\.|[#>$])|[0-9]{6,}|[\da-zA-Z_-]{32,}|[\da-z]+\.[a-z]{2,}\b/iu

// This path does not require a preference keyword. Never send recognised
// personal statements, examples, code, paths, or routine single-turn matches.
export function eligibleTurn(raw){
  if(typeof raw!=='string' || raw.length>500 || !modelAllowed(raw,true))return false
  const s=raw.normalize('NFKC').trim()
  return normalize(s).length>=6 && !blocked.test(s) && !excluded.test(s) && !markup.test(s) && !reverse.test(s) &&
    !/^(?:能否|能不能|怎么|为什么|如何|什么|请问|是不是|有没有)|(?:吗|么|呢|行不行|对不对)[。!]*$/.test(s) &&
    !personalSignal(s) && classify(s).subtype!=='decision'
}
const safe=(s,n)=>typeof s==='string' && s.length<=n && normalize(s).length>=2 &&
  modelAllowed(s,true) && !blocked.test(s) && !excluded.test(s) && !markup.test(s) && !reverse.test(s)

// The model can select evidence numbers, never supply the quotations, author,
// permissions, approval state, file contents, or an existing record to update.
export function interpret(answer,input){
  if(answer?.action!=='suggest')return null
  const {title,body,scene,subtype,indices,topic}=answer
  if(!['taste','preference'].includes(subtype) || !safe(scene,30) || /[，、,;；|]/u.test(scene) ||
    !safe(title,40) || !safe(body,140) || !safe(topic,28) || normalize(body).length<8 ||
    !Array.isArray(indices) || indices.length<3 || indices.length>input.length ||
    !indices.every((idx,i)=>Number.isInteger(idx)&&idx>0&&idx<=input.length&&(!i||indices[i-1]<idx)) ||
    indices.at(-1)!==input.length)return null
  const quotes=indices.map(i=>input[i-1])
  if(!quotes.every(eligibleTurn) || quotes.some((s,i)=>quotes.slice(0,i).some(t=>overlap(t,s).ratio>=0.85)))return null
  if(quotes.filter(s=>overlap(s,body).n>0).length<2)return null
  const scenes=quotes.map(guessScene).filter(Boolean)
  if(guessScene(scene) && scenes.length>=2 && scenes.filter(s=>s===guessScene(scene)).length<2)return null
  if(!overlap(title+topic,body+quotes.join(' ')).n)return null
  return {title:title.trim(),body:body.trim(),subtype,scene,topic:normalize(topic),indices}
}

export function seal(text,pem,aad) {
  const key=randomBytes(32),iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from(aad))
  const payload=Buffer.concat([cipher.update(text,'utf8'),cipher.final()])
  const wrapped=publicEncrypt({key:pem,oaepHash:'sha256'},key)
  key.fill(0)
  return Buffer.concat([wrapped,iv,cipher.getAuthTag(),payload])
}
export function unseal(row,privateKey) {
  const b=Buffer.from(row.payload)
  const key=privateDecrypt({key:privateKey,oaepHash:'sha256'},b.subarray(0,256))
  const cipher=createDecipheriv('aes-256-gcm',key,b.subarray(256,268))
  key.fill(0)
  cipher.setAAD(Buffer.from(row.workspace+row.connection+row.id))
  cipher.setAuthTag(b.subarray(268,284))
  return Buffer.concat([cipher.update(b.subarray(284)),cipher.final()]).toString('utf8')
}

export function semanticService({db,all,get,run},{pref,set,propose,route}){
  let active=null,privateKey=null,inflight=null,after=0
  const held=new Map()
  function configure(since){
    held.clear()
    inflight=null;privateKey=null;active=null;after=0
    if(pref('turnLease',null)){
      run('DELETE FROM draft_turns')
      run("DELETE FROM preferences WHERE key='turnLease'")
    }
    if(!Number.isSafeInteger(since)||since<=0)return {}
    db.exec(`CREATE TABLE IF NOT EXISTS draft_turns (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, connection TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
      session TEXT NOT NULL, at INTEGER NOT NULL, ended INTEGER, payload BLOB NOT NULL, tried INTEGER NOT NULL DEFAULT 0
    )`)
    const keys=generateKeyPairSync('rsa',{modulusLength:2048})
    privateKey=keys.privateKey
    active={since,until:Date.now()+90000,pem:keys.publicKey.export({format:'pem',type:'spki'})}
    set('turnLease',active)
    return {}
  }
  function capture(link,session,cwd,raw,standard,stop,folders){
    const lease=pref('turnLease',null),now=Date.now()
    if(!lease || now>=lease.until || now<=lease.since)return
    const workspace=hash(JSON.stringify([link.project_id,process.platform==='win32'?cwd.toLowerCase():cwd]))
    if(stop){
      run('UPDATE draft_turns SET ended=? WHERE workspace=? AND session=? AND ended IS NULL',now,workspace,session)
      return
    }
    if(typeof raw!=='string')return
    if(declinesRecording(raw) || reverse.test(raw) || standard){
      run('DELETE FROM draft_turns WHERE workspace=?',workspace)
      return
    }
    if(!eligibleTurn(raw))return
    const id=randomUUID()
    run('INSERT INTO draft_turns(id,workspace,connection,session,at,payload) VALUES(?,?,?,?,?,?)',
      id,workspace,link.id,session,now,seal(JSON.stringify({text:raw.trim(),folders}),lease.pem,workspace+link.id+id))
    run('DELETE FROM draft_turns WHERE workspace=? AND rowid NOT IN (SELECT rowid FROM draft_turns WHERE workspace=? ORDER BY rowid DESC LIMIT 6)',workspace,workspace)
    run('DELETE FROM draft_turns WHERE rowid NOT IN (SELECT rowid FROM draft_turns ORDER BY rowid DESC LIMIT 60)')
  }
  const rowsFor=w=>all('SELECT * FROM draft_turns WHERE workspace=? ORDER BY rowid',w)
  function claim(since,local=false){
    if(!active || active.since!==since)return {}
    const now=Date.now()
    if(active.until-now<60000){
      active.until=now+90000
      set('turnLease',active)
    }
    run('DELETE FROM draft_turns WHERE at<?',now-ttl)
    if(inflight && now-inflight.sent>jobLifetime)inflight=null
    if((!local && now<after) || inflight)return {}
    const jobs=all(`SELECT workspace FROM draft_turns GROUP BY workspace
      HAVING count(*)>=3 AND count(ended)=count(*) AND max(ended)<=?
      ORDER BY max(ended) DESC`,now-800)
    for(const {workspace} of jobs){
      const rows=rowsFor(workspace)
      const last=rows.at(-1)
      if(last.tried || last.ended<now-120000)continue
      run('UPDATE draft_turns SET tried=1 WHERE id=?',last.id)
      const lines=[]
      try{
        for(const row of rows){
          const {text,folders}=JSON.parse(unseal(row,privateKey))
          if(eligibleTurn(text) && !lines.some(l=>overlap(l.text,text).ratio>=0.85))lines.push({row,text,folders})
        }
      }catch{run('DELETE FROM draft_turns WHERE workspace=?',workspace);continue}
      if(lines.length<3 || lines.at(-1).row.id!==last.id)continue
      const id=randomUUID()
      inflight={id,workspace,rows,lines,sent:now}
      if(!local)after=now+60000
      return {id,turns:lines.map(l=>l.text)}
    }
    return {}
  }
  // A held suggestion retains only encrypted rows and selected identifiers.
  // Opening a desktop preview does not consume or submit the selection.
  function currentWindow({workspace,rows}){
    if(!active || rows[0].at<Date.now()-ttl)return false
    const current=rowsFor(workspace)
    return current.length===rows.length && current.every((r,i)=>r.id===rows[i].id)
  }
  function hold({id,indices}){
    if(!inflight || id!==inflight.id)return {}
    const job=inflight
    inflight=null
    if(!Array.isArray(indices) || indices.length!==3 || indices[2]!==job.lines.length-1 ||
       !indices.every((n,i)=>Number.isInteger(n)&&n>=0&&(!i||indices[i-1]<n)) || !currentWindow(job))return {}
    const chosen=indices.map(n=>job.lines[n])
    const signature=hash(JSON.stringify([job.workspace,...chosen.map(l=>normalize(l.text))]))
    if(pref('reminderHistory',[]).includes(signature))return {}
      const info={id,kind:'judgment',subtype:'preference',count:1,turnCount:3,scenes:[],organize:true,multi:true}
    held.set(job.workspace,{info,workspace:job.workspace,rows:job.rows,signature,selected:chosen.map(l=>l.row.id),shown:false})
    return info
  }
  function selectedLines(entry){
    const lines=entry.rows.filter(r=>entry.selected.includes(r.id)).map(row=>({row,...JSON.parse(unseal(row,privateKey))}))
    return lines.length===3 && lines.every(l=>eligibleTurn(l.text))?lines:null
  }
  function ready(unseen=false,fullPreview=false){
    for(const [w,entry] of held) {
      if(!currentWindow(entry)){held.delete(w);continue}
      if(unseen && entry.shown)continue
      if(unseen && fullPreview){
        const lines=selectedLines(entry)
        if(!lines){held.delete(w);continue}
        return {...entry.info,fullPreview:true,preview:lines.map((l,i)=>(i+1)+'. '+l.text).join('\n\n')}
      }
      return entry.info
    }
    return null
  }
  function markShown(id){
    for(const entry of held.values())if(entry.info.id===id && !entry.shown){
      entry.shown=true
      return true
    }
    return false
  }
  function take({id,since}){
    if(!active || since!==active.since || inflight)return {}
    for(const [workspace,entry] of held){
      if(id!==entry.info.id)continue
      held.delete(workspace)
      if(!currentWindow(entry))return {}
      const rows=entry.rows
      const lines=selectedLines(entry)
      if(!lines)return {}
      inflight={id,workspace,rows,lines,signature:entry.signature,sent:Date.now(),requested:true}
      return {id,turns:lines.map(l=>l.text)}
    }
    return {}
  }
  function finish({id,result,retry}){
    if(!inflight || inflight.id!==id)return {applied:false}
    const {workspace,rows,lines,sent,requested,signature}=inflight
    if(retry && requested && currentWindow(inflight)){
      hold({id,indices:[0,1,2]})
      const queued=held.get(workspace)
      if(queued)queued.shown=true
      return {applied:false}
    }
    inflight=null
    const current=rowsFor(workspace)
    if(Date.now()-sent>jobLifetime || rows[0].at<Date.now()-ttl || current.length!==rows.length ||
       current.some((r,i)=>r.id!==rows[i].id))return {applied:false}
    const candidate=interpret(result,lines.map(l=>l.text))
    if(signature && (candidate || result?.action==='skip'))set('reminderHistory',[...pref('reminderHistory',[]),signature].slice(-120))
    if(!candidate)return {applied:false}
    const selected=candidate.indices.map(i=>lines[i-1])
    const link=get('SELECT * FROM connectors WHERE id=? AND can_propose=1',rows.at(-1).connection)
    if(!link)return {applied:false}
    const {title,body,subtype,scene,topic}=candidate
    // Stable subject within this workspace. Never overwrite old approvals or
    // re-propose an ignored topic. Compare nearby wording locally as well.
    const key=hash(workspace+':'+scene+':'+topic)
    const folders=selected.at(-1).folders
    const hint=typeof result.project==='string' && selected.some(l=>l.text.includes(result.project))?result.project:''
    const project=link.project_id==='global'?route({body,subtype,scenes:[scene],folders,hint}).id:link.project_id
    const prior=all(`SELECT i.id,i.data FROM items i JOIN catalog c ON c.id=i.id
      WHERE c.subtype IN ('taste','preference') AND i.project_id=?
      AND EXISTS(SELECT 1 FROM json_each(c.scenes) WHERE value=?) ORDER BY i.updated DESC LIMIT 200`,project,scene)
    if(prior.some(p=>pref('semantic:'+p.id,null)?.key===key || overlap(JSON.parse(p.data).body,body).ratio>=0.73)){
      run('DELETE FROM draft_turns WHERE workspace=?',workspace)
      return {applied:false,duplicate:true}
    }
    const evidence=selected.map(({row,text},i)=>{
      const label=get('SELECT label FROM connectors WHERE id=?',row.connection).label
      return (i+1)+'  ·  '+label+'\n'+text
    }).join('\n\n')
    const v=propose(link,{kind:'judgment',subtype,title,body,scenes:[scene],evidence},'',folders,hint)
    run('DELETE FROM draft_turns WHERE workspace=?',workspace)
    if(v.duplicate)return {applied:false,duplicate:true}
    set('semantic:'+v.id,{key,count:selected.length,titleHash:hash(title)})
    run('UPDATE signals SET due=?,shown=? WHERE id=?',Date.now(),requested?Date.now():null,v.id)
    return {applied:true,id:v.id}
  }
  return {configure,capture,claim,finish,hold,ready,take,markShown}
}
