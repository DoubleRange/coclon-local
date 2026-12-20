// Dedicated owner channel. No HTTP listener or public URL is created.
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { isAbsolute } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { configuration } from '../lib/connection-config.mjs'
import { compare } from '../ui/compare.mjs'
import { codexHome, installCodex, detachCodex } from '../lib/client-setup.mjs'

const home = process.argv[2]
if (!home || !isAbsolute(home)) process.exit(2)
const lib = createLibrary(home)
const root=codexHome(home)
let pending
function dispatch(op,args) {
  if (op==='compare') return compare(args.before,args.after)
  if (op==='cancelSetup') {pending=undefined;return {}}
  if (op==='installCodex') {
    if(!pending || !args.confirm || args.id!==pending.id || args.root!==root || !lib.owner('state').links.some(l=>l.id===args.id)) throw new Error()
    const receipt=installCodex(root,pending)
    pending=undefined
    try {lib.owner('rememberSetup',receipt)}
    catch(err) {detachCodex(root,receipt);throw err}
    return {ok:true}
  }
  if(op==='detachCodex' && args.confirm===true){
    const receipt=lib.owner('setup',{id:args.id})
    if(receipt && receipt.id===args.id)detachCodex(root,receipt)
    return {ok:true}
  }
  if(['rememberSetup','setup'].includes(op))throw new Error()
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
      let value = dispatch(op,args||{})
      if (op==='connect') {
        try { value=configuration(home,value);value.root=root;pending=value }
        catch (err) { lib.owner('revoke',{id:value.id}); throw err }
      }
      reply = {ok:true,value}
    } catch (err) {
      reply = {ok:false,error:err.statusCode ? err.message : '保存或读取失败，请检查本机磁盘空间与资料目录权限',code:err.statusCode||500}
    }
    if (!process.stdout.write(JSON.stringify(reply)+'\n')) await once(process.stdout,'drain')
  }
} finally { lib.close() }
