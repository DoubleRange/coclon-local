// Called only after the desktop owner explicitly confirms an installation
// or removal. No discovery, scanning, writing trust or launching an agent.
import { homedir } from 'node:os'
import { randomUUID,createHash } from 'node:crypto'
import { mkdirSync, lstatSync, closeSync, readFileSync, renameSync, unlinkSync, writeFileSync, openSync, fsyncSync, linkSync } from 'node:fs'
import { resolve, join, isAbsolute } from 'node:path'
import toml from '../vendor/smol-toml/index.cjs'

const fail=msg=>{throw Object.assign(new Error(msg),{statusCode:400})}
const hash=x=>createHash('sha256').update(x).digest('hex')
const dictionary=obj=>obj && typeof obj==='object' && !Array.isArray(obj)
const regular=(path,dir=false)=>{
  const stat=lstatSync(path,{throwIfNoEntry:false})
  if(!stat)return false
  if(stat.isSymbolicLink() || (dir?!stat.isDirectory():!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024))fail('配置文件不适合直接修改，请改用手动配置。')
  return true
}
export function codexHome(home) {
  if(process.env.COCLON_ISOLATED==='1')return join(home,'test-client')
  const path=process.env.CODEX_HOME || join(homedir(),'.codex')
  return isAbsolute(path)&&!path.startsWith('\\\\') ? resolve(path) : ''
}
function current(path) {
  if(!regular(path))return null
  try {return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(path))}
  catch{fail('现有配置不是 UTF-8 文本，请手动添加连接。')}
}
function rewrite(path,before,after){
  if(before===after)return
  if(after!==null && Buffer.byteLength(after)>4*1024*1024)fail('写入后配置将超过 4 MiB，请先精简配置。')
  if(after===null){
    if(current(path)!==before)fail('配置在移除时发生变化，请重试。')
    unlinkSync(path)
    return
  }
  const tmp=path+'.coclon-'+randomUUID()
  const fd=openSync(tmp,'wx',0o600)
  try{
    try {writeFileSync(fd,after,'utf8');fsyncSync(fd)}finally{closeSync(fd)}
    if(current(path)!==before)fail('配置在写入时发生变化，请重试。')
    if(before===null)linkSync(tmp,path)
    else renameSync(tmp,path)
  }finally{try{unlinkSync(tmp)}catch{}}
}
const strip=s=>s.replace(/^\uFEFF/,'')
export {current,regular,rewrite,fail,hash,dictionary,strip}
const prefixes=id=>['# COCLON '+id+' BEGIN','# COCLON '+id+' END']
function addToml(text,config){
  const [begin,end]=prefixes(config.id)
  const eol=text.includes('\r\n')?'\r\n':'\n'
  if(text.includes(begin)||text.includes(config.name))fail('配置已存在，请核对原连接。')
  const block=[begin,...config.codex.split('\n'),end,''].join(eol)
  const after=text+(text&&!text.endsWith('\n')?eol:'')+block
  try {
    const before=toml.parse(strip(text))
    const next=toml.parse(strip(after))
    if(before.mcp_servers?.[config.name] || next.mcp_servers?.[config.name]?.env?.COCLON_CONNECTION!==JSON.parse(config.entry).env.COCLON_CONNECTION)throw new Error()
  }catch{fail('无法安全合并现有 config.toml，请使用手动配置。')}
  return {after,digest:hash(block)}
}
function removeToml(text,receipt) {
  const [begin,end]=prefixes(receipt.id)
  const start=text.indexOf(begin)
  const last=text.indexOf(end,start)
  if(start<0)return text
  if(last<0 || (start && text[start-1]!=='\n'))fail('配置段已被改动，请手动移除。')
  const offset=last+end.length
  const finish=offset+(text.slice(offset).startsWith('\r\n')?2:1)
  const segment=text.slice(start,finish)
  if(hash(segment)!==receipt.digest)fail('配置段已被改动，请手动移除。')
  const after=text.slice(0,start)+text.slice(finish)
  try{toml.parse(strip(after))}catch{fail('请手动移除配置，当前文件无法安全修改。')}
  return after
}
function changeHooks(text,add,digest){
  let config
  try {
    const content=strip(text)
    // Preserve unknown values. Do not rewrite ambiguous JSON with duplicate
    // keys, unsafe integers or hand-edited JSONC.
    config=JSON.parse(content||'{}',(_,v)=>{
      if(typeof v==='number' && (!Number.isFinite(v) || (Number.isInteger(v)&&!Number.isSafeInteger(v)))) throw new Error()
      return v
    })
    if((content.match(/"(?:\\.|[^"\\])*"\s*:/g)||[]).length !==
        (JSON.stringify(config).match(/"(?:\\.|[^"\\])*"\s*:/g)||[]).length)throw new Error()
    if(!dictionary(config))throw new Error()
    if(!Object.hasOwn(config,'hooks')) config.hooks={}
    if(!dictionary(config.hooks))throw new Error()
    let changed=false
    for(const event of ['UserPromptSubmit','Stop']){
      const old=Object.hasOwn(config.hooks,event)?config.hooks[event]:[]
      if(!Array.isArray(old))throw new Error()
      if(add) {
        config.hooks[event]=[...old,add.hooks[event][0]]
        changed=true
      } else {
        const filtered=old.filter(v=>hash(JSON.stringify(v))!==digest)
        if(filtered.length!==old.length){config.hooks[event]=filtered;changed=true}
      }
    }
    if(!changed)return text
    const eol=text.includes('\r\n')?'\r\n':'\n'
    return (text.startsWith('\uFEFF')?'\uFEFF':'')+JSON.stringify(config,null,2).replaceAll('\n',eol)+eol
  }catch{fail('当前 hooks.json 格式无法安全合并，请改用手动配置。')}
}
function writeBoth(root,config,receipt) {
  if(!root||!isAbsolute(root))fail('请检查客户端目录。')
  const installing=!!config
  if(!regular(root,true)){
    if(!installing)return
    mkdirSync(root,{recursive:true,mode:0o700})
  }
  const path=join(root,'config.toml'), hp=join(root,'hooks.json')
  if ((config??receipt).eventsOnly) {
    const hook=installing?JSON.parse(config.hooks):null
    const hookHash=installing?hash(JSON.stringify(hook.hooks.UserPromptSubmit[0])):receipt.hookHash
    const before=current(hp)
    if(installing||before!==null)rewrite(hp,before,changeHooks(before??'',hook,hookHash))
    return installing?{id:config.id,hookHash,root,eventsOnly:true}:{ok:true}
  }
  const text=current(path)
  const {after,digest}=installing?addToml(text??'',config):{after:text===null?null:removeToml(text,receipt)}
  const hook=installing && config.hooks?JSON.parse(config.hooks):null
  const hookHash=installing?(hook ? hash(JSON.stringify(hook.hooks.UserPromptSubmit[0])):''):receipt.hookHash
  const oldHooks=hookHash?current(hp):null
  const newHooks=hookHash && (installing||oldHooks!==null) ? changeHooks(oldHooks??'',hook,hookHash):oldHooks
  rewrite(path,text,after)
  try {rewrite(hp,oldHooks,newHooks)}
  catch(err) {
    try {
      if(text===null){if(current(path)===after)unlinkSync(path)}
      else rewrite(path,after,text)
    } catch{fail('配置在保存期间被修改，请检查两个配置文件。')}
    throw err
  }
  return installing ? {id:config.id,digest,hookHash,root} : {ok:true}
}
export function installCodex(root,config) {return writeBoth(root,config,null)}
export function detachCodex(root,receipt) {
  if(receipt.root!==root)fail('客户端位置已变更，请手动移除旧配置。')
  return writeBoth(root,null,receipt)
}
