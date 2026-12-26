// Desktop-only, volatile. No transcript query, conversation resume or API call.
import {watch, lstatSync, readdirSync, openSync, closeSync, readSync, fstatSync, realpathSync} from 'node:fs'
import {isAbsolute, join, relative, sep} from 'node:path'
import {createHmac,randomBytes,randomUUID} from 'node:crypto'
import {createServer,connect} from 'node:net'
import {tmpdir} from 'node:os'
import {detachClient} from './clients.mjs'
import {sensitive,declinesRecording} from './classify.mjs'
import {codexHome,fail} from './client-setup.mjs'

const expiry=30*60*1000
const maxLine=512*1024
const allowed=text=>typeof text==='string' && text.trim() && text.length<=64000 &&
  !sensitive(text) && !declinesRecording(text) && !text.includes('\0')

export function recentTurn(clock=Date.now){
  let active
  function current(){
    if(active && clock()-active.at>=expiry)active=undefined
    return active
  }
  return {
    clear(id){if(!id || id===active?.id)active=undefined},
    captureId(id){return id && current()?.id===id?active.captureId:undefined},
    message(source,key,text,stamp=clock(),turn='',captureId){
      if(current() && stamp<active.stamp)return false
      active={source,key,turn,stamp,at:clock(),id:randomUUID(),input:allowed(text)?text:'',reply:'',captureId}
      return !!active.input
    },
    answer(key,text,stamp=clock(),turn='',inProgress=false){
      if(!current() && inProgress && allowed(text)){
        active={source:'Codex',key,turn,stamp,at:clock(),id:randomUUID(),input:'',reply:text,answerAt:clock()}
        return
      }
      if(!active?.input || active.key!==key || stamp<active.stamp ||
        (active.turn && turn && active.turn!==turn) || !allowed(text))return
      active.reply=text
      active.answerAt=clock()
    },
    read(){
      if(!current())return {}
      if(!active.input && !active.reply)return {excluded:true}
      const {source,at,id,input,reply,answerAt}=active
      return {source,at,id,input,reply,answerAt}
    }
  }
}

function safeStat(path,dir=false){
  try {
    const info=lstatSync(path)
    if(!info.isSymbolicLink() && (dir?info.isDirectory():info.isFile() && info.nlink===1))return info
  }catch{}
}
export function sessionRoot(home){
  const root=codexHome(home)
  if(!root || !isAbsolute(root) || /^[\\/]{2}/.test(root) || !safeStat(root,true))return ''
  const path=join(root,'sessions')
  return safeStat(path,true) && realpathSync.native(path)===path?path:''
}
const roll=/^rollout-[\w.-]+\.jsonl$/i
function valid(path){
  const parts=path.split(sep)
  return parts.length===4 && /^\d{4}$/.test(parts[0]) && /^\d\d$/.test(parts[1]) &&
    /^\d\d$/.test(parts[2]) && roll.test(parts[3])
}
function files(root,visit,depth=0){
  let entries
  try{entries=readdirSync(root,{withFileTypes:true})}catch{return}
  for(const e of entries){
    if(e.isSymbolicLink())continue
    const p=join(root,e.name)
    if(depth===3){if(e.isFile() && roll.test(e.name))visit(p)}
    else if(e.isDirectory() && (depth===0?/^\d{4}$/:/^\d\d$/).test(e.name))files(p,visit,depth+1)
  }
}

// Parse only public event messages. Ignore response_item (duplicates, tools,
// system/developer messages), intermediate commentary and internal analysis.
export function followCodex(root,onEvent,clock=Date.now,acceptInProgress=true){
  const offsets=new Map(),started=clock(),changed=new Set()
  // A single submission can appear as both a flat event and a typed item.
  // Keep only keyed digests in memory, never a second copy of a prompt.
  const digestKey=randomBytes(32),seen=new Map()
  let watcher,closed=false,lastScan=started,healthy=true
  function entry(info,start){
    return {ino:info.ino,pos:start,partial:Buffer.alloc(0),skip:false,cwd:'',turn:'',checked:false,inProgress:acceptInProgress&&start>0}
  }
  function duplicate(file,path,turn,text,typed,at){
    const digest=createHmac('sha256',digestKey).update(path).update('\0')
      .update(text.replace(/\r\n/g,'\n').trim()).digest('base64')
    if(turn){
      // A late second encoding can follow turn_complete, even while another
      // turn is active. Scope to both file and turn, including after a clear.
      const id=createHmac('sha256',digestKey).update(digest).update(String(turn)).digest('base64')
      if(seen.has(id) && at-seen.get(id)<expiry)return true
      if(seen.size>=128)seen.delete(seen.keys().next().value)
      seen.set(id,at)
    }
    // Without turn IDs, pair only neighboring opposite encodings.
    const last=file.last
    if(last && (!last.turn || !turn) && last.typed!==typed && last.digest===digest && Math.abs(last.at-at)<3000){
      file.last=null
      return true
    }
    file.last={turn,typed,digest,at}
    return false
  }
  function mark(path){
    const info=safeStat(path)
    if(info)offsets.set(path,entry(info,info.size))
  }
  function openWatcher(){
    try{
      watcher=watch(root,{recursive:true,persistent:false},(_,name)=>{
        if(name && valid(name))changed.add(join(root,name))
      })
      watcher.on('error',()=>{watcher?.close();watcher=null;lastScan=0})
    }catch{watcher=null}
  }
  openWatcher()
  // Initial pass reads sizes only. Already-open conversations may live in
  // older date directories, so looking just under today's date loses them.
  files(root,mark)
  function meta(file,fd,info){
    // For a pre-existing file inspect only the first session header, never
    // replay a previous turn. Use a bounded prefix for long instructions.
    const buffer=Buffer.alloc(Math.min(16384,info.size))
    const n=readSync(fd,buffer,0,buffer.length,0)
    const nl=buffer.indexOf(10)
    if(n===info.size && nl<0)return false
    const first=buffer.toString('utf8',0,nl<0?n:nl)
    let head
    try{head=JSON.parse(first)}catch{
      if(n<buffer.length || !first.includes('"session_meta"'))return false
      const m=first.match(/"cwd"\s*:\s*("(?:\\.|[^"\\])*")/)
      const origin=first.match(/"source"\s*:\s*"(cli|vscode|exec|appServer|app_server)"/)
      if(!m || !origin || /"subagent"\s*:/.test(first))return false
      head={type:'session_meta',payload:{cwd:JSON.parse(m[1]),source:origin[1]}}
    }
    const h=head?.payload
    if(head?.type!=='session_meta'|| !['cli','vscode','exec','appServer','app_server'].includes(h?.source) ||
      typeof h.cwd!=='string' || !isAbsolute(h.cwd) || /^[\\/]{2}/.test(h.cwd) || h.parent_thread_id)return false
    file.cwd=h.cwd
    return true
  }
  function parse(line,file,key){
    if(!line.includes('"event_msg"')&&!line.includes('"turn_context"'))return
    const {timestamp,type,payload}=JSON.parse(line)
    let p=payload
    const at=Date.parse(timestamp)
    if(!Number.isFinite(at)||at<started||at<clock()-expiry||at>clock()+5000||!p)return
    if(type==='turn_context'){
      if(typeof p.cwd==='string' && isAbsolute(p.cwd) && !/^[\\/]{2}/.test(p.cwd))file.cwd=p.cwd
      if(p.turn_id)file.turn=p.turn_id
      return
    }
    if(type!=='event_msg')return
    if(p.type==='task_started'||p.type==='turn_started'){
      file.last=null
      file.turn=p.turn_id||''
      file.seen=false;file.inProgress=false
      const cause=p.turn_attribution
      file.skipTurn=!!(cause?.parent_turn_id || cause?.initiating_agent_path ||
        /automation|subagent|scheduled|review|hook/i.test(cause?.turn_trigger||''))
      return
    }
    if(file.skipTurn)return
    // Recent clients persist typed items instead of the former flat events.
    // Only consume completed, visible text. Never parse internal response
    // items, command arguments, expanded attachments or tool results.
    if(p.type==='item_completed'){
      const item=p.item
      if(!['UserMessage','AgentMessage'].includes(item?.type) || !Array.isArray(item.content))return
      const message=item.content.filter(x=>x.type==='text' && typeof x.text==='string').map(x=>x.text).join('\n')
      if(!message)return
      p={type:item.type==='UserMessage'?'user_message':'agent_message',phase:item.phase,message,turn_id:p.turn_id}
    }
    const turn=p.turn_id||file.turn
    const event={at,key,turn,cwd:file.cwd,inProgress:file.inProgress}
    if(p.type==='user_message' && typeof p.message==='string'){
      if(duplicate(file,key,turn,p.message,payload.type==='item_completed',at))return
      file.seen=true;file.inProgress=false
      onEvent({...event,role:'user',text:p.message})
    }else if((file.seen || file.inProgress) && p.type==='agent_message' && p.phase==='final_answer'){
      onEvent({...event,role:'reply',text:p.message})
      file.inProgress=false
    }else if((file.seen || file.inProgress) && ['task_complete','turn_complete','turn_aborted'].includes(p.type)){
      if(typeof p.last_agent_message==='string')onEvent({...event,role:'reply',text:p.last_agent_message})
      if(file.seen)onEvent({...event,role:'stop'})
      file.seen=false;file.inProgress=false;file.last=null;file.turn=''
    }
  }
  function processFile(path){
    if(!valid(relative(root,path)))return
    const info=safeStat(path)
    if(!info){offsets.delete(path);return}
    let file=offsets.get(path)
    if(file && file.ino===info.ino && file.pos===info.size)return
    if(!file || file.ino!==info.ino || file.pos>info.size){
      file=entry(info,0)
      offsets.set(path,file)
    }
    if(realpathSync.native(path)!==path || !info.size)return
    const fd=openSync(path,'r')
    try{
      const stat=fstatSync(fd)
      if(stat.ino!==info.ino || stat.nlink!==1)return
      if(!file.checked){
        if(!meta(file,fd,info))return
        file.checked=true
      }
      // Never read a whole large log on change. Discard oversized individual
      // lines (e.g. encoded attachments), resume at the next complete line.
      const buf=Buffer.allocUnsafe(Math.min(1024*1024,info.size-file.pos))
      const count=readSync(fd,buf,0,buf.length,file.pos)
      file.pos+=count
      if(file.pos<info.size)changed.add(path)
      let begin=0
      while(begin<count){
        const nl=buf.indexOf(10,begin)
        const end=nl<0 || nl>=count?count:nl
        if(file.partial.length+end-begin>maxLine)file.skip=true
        if(!file.skip)file.partial=Buffer.concat([file.partial,buf.subarray(begin,end)])
        if(end<count){
          if(!file.skip)try{parse(file.partial.toString('utf8'),file,path)}catch{}
          file.partial=Buffer.alloc(0);file.skip=false
        }
        begin=end+1
      }
    } finally{closeSync(fd)}
  }
  function poll(force=false){
    if(closed)return
    healthy=!!safeStat(root,true)
    if(!healthy)return
    if(force || clock()-lastScan>(watcher?30000:1800)){
      lastScan=clock()
      for(const [id,at] of seen)if(lastScan-at>=expiry)seen.delete(id)
      for(const file of offsets.values())if(file.last && lastScan-file.last.at>=3000)file.last=null
      files(root,p=>changed.add(p))
    }
    const batch=Array.from(changed)
    changed.clear()
    for(const p of batch)try{processFile(p)}catch{changed.add(p)}
  }
  const timer=setInterval(poll,350)
  timer.unref()
  return {poll,healthy:()=>healthy,close(){closed=true;clearInterval(timer);watcher?.close();changed.clear();offsets.clear();seen.clear()}}
}

// Other event adapters live in separate short-lived processes. One local
// IPC endpoint per desktop session. No network port and no plaintext spool.
const socketPath=nonce=>process.platform==='win32'?'\\\\.\\pipe\\coclon-'+nonce:join(tmpdir(),'coclon-'+nonce+'.sock')
export function forwardRecent({pipe,id,session,stop,captureId},event){
  if(!/^[0-9a-f-]{36}$/.test(pipe))return
  const text=stop?event.last_assistant_message:event.prompt
  if(stop && !allowed(text))return
  const at=Number.isSafeInteger(event.observedAt)?event.observedAt:Date.now()
  const socket=connect(socketPath(pipe))
  socket.setTimeout(750,()=>socket.destroy())
  socket.on('error',()=>{})
  socket.once('connect',()=>socket.end(JSON.stringify({id,session,stop,captureId,at,text:allowed(text)?text:''})))
}
export function desktopRecent(home,lib){
  const {owner}=lib,turn=recentTurn()
  let reader,server,linkId='',problem=false
  let paused=owner('state').settings.capturePaused===true
  const sweep=setInterval(()=>turn.read(),30000)
  sweep.unref()
  const sockets=new Set()
  function stopPipe(){
    if(server){server.close();server=undefined}
    for(const socket of sockets)socket.destroy()
    sockets.clear()
  }
  function pipe(){
    stopPipe()
    if(paused || !owner('recentEvents').enabled)return
    const nonce=randomUUID()
    const endpoint=createServer(socket=>{
      if(paused || server!==endpoint){socket.destroy();return}
      sockets.add(socket)
      socket.once('close',()=>sockets.delete(socket))
      let data=''
      socket.on('error',()=>{})
      socket.setTimeout(1000,()=>socket.destroy())
      socket.setEncoding('utf8')
      socket.on('data',chunk=>{data+=chunk;if(data.length>400000)socket.destroy()})
      socket.on('end',()=>{
        try{
          if(paused || server!==endpoint || !owner('recentEvents').enabled)return
          const {id,session,stop,text,captureId,at}=JSON.parse(data)
          if(at!==undefined && (!Number.isSafeInteger(at) || at>Date.now()+5000 || Date.now()-at>=expiry))return
          if(captureId!==undefined && !/^[0-9a-f-]{36}$/.test(captureId))return
          const link=owner('state').links.find(l=>l.id===id && l.installed && l.discovery && !l.localSession)
          if(!link || typeof session!=='string')return
          if(stop)turn.answer(session,text,at)
          else turn.message(link.name,session,text,at,'',captureId)
        }catch{}
      })
    })
    server=endpoint
    endpoint.on('error',()=>{if(server===endpoint)server=undefined})
    endpoint.listen(socketPath(nonce),()=>{if(server===endpoint)try{owner('recentPipe',{pipe:nonce})}catch{stopPipe()}})
    endpoint.unref()
  }
  function start(acceptInProgress=true){
    reader?.close();reader=null;problem=false
    const local=owner('state').links.find(l=>l.localSession)
    linkId=local?.id||''
    if(paused || !linkId)return
    const root=sessionRoot(home)
    if(!root){problem=true;return}
    reader=followCodex(root,e=>{
      const {key,role,text,at,cwd}=e
      if(role==='reply'){turn.answer(key,text,at,e.turn,e.inProgress);return}
      const captureId=role==='user'?randomUUID():undefined
      if(role==='user')turn.message('Codex',key,text,at,e.turn,captureId)
      const event={session_id:key.split(sep).at(-1),cwd,observedAt:at,captureId,
        hook_event_name:role==='user'?'UserPromptSubmit':'Stop',prompt:role==='user'?text:undefined}
      lib.captureLocal(linkId,event)
    },Date.now,acceptInProgress)
  }
  function enable(confirm){
    if(confirm!==true)fail('请确认读取本机 Codex 的新消息。')
    const root=sessionRoot(home)
    if(!root)fail('没有找到本机 Codex 会话目录，请先在本机发一条消息。')
    const old=owner('state').links.find(l=>l.client==='codex' && l.allWorkspaces && l.installed)
    if(old?.localSession){start();return {ok:true}}
    if(old && (!old.eventsOnly || old.canRead))fail('请先检查 Codex 的工具连接，避免重复接入。')
    const {id}=old||owner('connect',{client:'codex',name:'Codex · 提醒',automatic:true,canRead:false,canPropose:true,allWorkspaces:true})
    const previous=owner('setup',{id})
    try{
      owner('rememberSetup',{id,client:'codex',root:codexHome(home),eventsOnly:true,localSession:true})
      if(previous)detachClient(home,previous)
    }catch(error){
      if(old)owner('rememberSetup',previous)
      else owner('revoke',{id})
      throw error
    }
    turn.clear();start()
    return {ok:true}
  }
  start();pipe()
  return {
    enable,
    pause(value){
      if(paused===value)return
      paused=value
      // Discard all handles and partial lines. Resume from the new end of
      // every file and a fresh IPC endpoint, including after a paused restart.
      turn.clear();start(false);pipe()
    },
    status(){return {enabled:!!linkId,capturePaused:paused,available:!paused&&!!sessionRoot(home),offline:problem||!!reader&&!reader.healthy(),
      other:owner('recentEvents').enabled}},
    read(refresh=true){
      reader?.poll(refresh)
      const preview=turn.read(),id=turn.captureId(preview.id)
      const stage=id?owner('decisionStatus',{id}).stage:''
      return {...this.status(),...preview,stage:stage||''}
    },
    clear(id){
      const captureId=turn.captureId(id)
      const result=captureId?owner('cancelDecision',{id:captureId}):{}
      if(id)turn.clear(id)
      return result
    },
    toggle(args){owner('recentToggle',args);turn.clear();pipe();return {}},
    revoked(id){turn.clear();if(id===linkId)start()},
    close(){reader?.close();stopPipe();clearInterval(sweep);turn.clear()}
  }
}
