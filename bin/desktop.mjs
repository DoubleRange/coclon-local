// Dedicated owner channel. No HTTP listener or public URL is created.
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { isAbsolute } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { reminderEngine } from '../lib/ranking.mjs'
import { configuration } from '../lib/connection-config.mjs'
import { compare } from '../ui/compare.mjs'
import { details,installClient,detachClient,updateReminders } from '../lib/clients.mjs'
import { detectClients,enableReminders,enableContext } from '../lib/detect.mjs'
import {desktopRecent} from '../lib/recent.mjs'

const home = process.argv[2]
if (!home || !isAbsolute(home)) process.exit(2)
const lib = createLibrary(home)
const ranking = reminderEngine(home,lib.owner)
const recent=desktopRecent(home,lib)
let pending
function dispatch(op,args) {
  if(op==='detectClients')return {clients:detectClients(home)}
  if(op==='enableContext')return enableContext(home,lib.owner,args)
  if(op==='pauseCapture'){
    const result=lib.owner(op,args)
    recent.pause(result.paused)
    if(result.paused)ranking.stop()
    return result
  }
  if(op==='recent')return recent.read(args?.refresh!==false)
  if(op==='clearRecent')return recent.clear(args.id)
  if(op==='localCodex')return recent.enable(args.confirm)
  if(op==='toggleRecent')return recent.toggle(args)
  if(op==='revoke'){const result=lib.owner(op,args);recent.revoked(args.id);return result}
  if(op==='state')return {...lib.owner(op),recent:recent.status()}
  if(op==='enableReminders'){
    if(args?.localCodex===true && args.confirm===true && args.ids?.includes('codex')){
      const ids=args.ids.filter(id=>id!=='codex')
      const {results}=ids.length?enableReminders(home,lib.owner,{...args,ids}):{results:[]}
      try{recent.enable(true);results.push({client:'codex',name:'Codex',status:'local'})}
      catch(e){results.push({client:'codex',name:'Codex',status:'failed',error:e.statusCode?e.message:'请检查本机会话目录。'})}
      return {results}
    }
    return enableReminders(home,lib.owner,args)
  }
  if(op==='updateReminders')return updateReminders(home,lib.owner,args)
  if (op==='compare') return compare(args.before,args.after)
  if (op==='cancelSetup') {pending=undefined;return {}}
  if (op==='installCodex'||op==='installClient') {
    if(!pending || args.confirm!==true || args.id!==pending.id || args.root!==pending.root ||
      (op==='installCodex'&&pending.client!=='codex') || !lib.owner('state').links.some(l=>l.id===args.id))throw new Error()
    const receipt=installClient(home,pending)
    pending=undefined
    try {lib.owner('rememberSetup',receipt)}
    catch(err) {detachClient(home,receipt);throw err}
    return {ok:true}
  }
  if((op==='detachCodex'||op==='detachClient') && args.confirm===true){
    const receipt=lib.owner('setup',{id:args.id})
    if(receipt && receipt.id===args.id)detachClient(home,receipt)
    return {ok:true}
  }
  if(['rememberSetup','setup','recentPipe','recentToggle'].includes(op))throw new Error()
  return lib.owner(op,args)
}
const lines = createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false})
process.stdout.on('error',()=>process.stdin.destroy())
try {
  for await (const line of lines) {
    if (!line) continue
    let reply
    try {
      const {op,args} = JSON.parse(line)
      let value = op==='rankTick'?await ranking.poll(args||{}):dispatch(op,args||{})
      if(op==='sceneChoices')value.names=await ranking.related(args.body,value.names)
      if(op==='decisionResult'&&value.id)value.names=await ranking.related(value.body,value.names)
      if (op==='connect') {
        pending=undefined
        try {
          const client=args.client??'codex'
          if(client==='other'&&value.hookToken)throw new Error()
          const conf={...configuration(home,value,client),...details(home,client,value)}
          pending={...conf,hookToken:value.hookToken}
          value=conf
        }
        catch (err) { lib.owner('revoke',{id:value.id}); throw err }
      }
      reply = {ok:true,value}
    } catch (err) {
      reply = {ok:false,error:err.statusCode ? err.message : '保存或读取失败，请检查本机磁盘空间与资料目录权限',code:err.statusCode||500}
    }
    if (!process.stdout.write(JSON.stringify(reply)+'\n')) await once(process.stdout,'drain')
  }
} finally {
  ranking.stop()
  recent.close()
  try{lib.owner('semanticMode',{since:0});lib.owner('judgeMode',{since:0,closing:true})}finally{lib.close()}
}
