// Edit only the owned entries. Receipts contain hashes, never settings or tokens.
import { mkdirSync } from 'node:fs'
import { join,dirname } from 'node:path'
import jsonc from '../vendor/jsonc-parser/index.cjs'
import {current,regular,rewrite,fail,hash,dictionary,strip} from './client-setup.mjs'

const conflict=()=>fail('客户端配置已被修改。为保留你的改动，请手动核对连接。')
const invalid=()=>fail('无法安全合并客户端配置。请检查文件格式、重复字段和权限。')
const digest=x=>hash(JSON.stringify(x,(_,v)=>dictionary(v)
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v))

function parse(text,comments){
  const errors=[]
  const tree=jsonc.parseTree(text,errors,{allowTrailingComma:comments,disallowComments:!comments})
  if(errors.length||tree?.type!=='object')invalid()
  const queue=[tree]
  while(queue.length) {
    const node=queue.pop()
    if(node.type==='object') {
      const fields=node.children.map(field=>field.children[0].value)
      if(new Set(fields).size!==fields.length || fields.includes('__proto__'))invalid()
    }
    if(node.children)for(const child of node.children)queue.push(child)
  }
  return jsonc.getNodeValue(tree)
}
// jsonc.modify can consume trailing comments (and part of the last array
// member) on removal. Delete just this member and one separator, preserving
// surrounding trivia, even in compact arrays and JSONC with a trailing comma.
function remove(text,keys){
  const tree=jsonc.parseTree(text,[],{allowTrailingComma:true})
  const value=jsonc.findNodeAtLocation(tree,keys)
  if(!value)conflict()
  const item=value.parent.type==='property'?value.parent:value
  const siblings=item.parent.children
  const index=siblings.indexOf(item)
  const previous=siblings[index-1]
  const edits=[{offset:item.offset,length:item.length,content:''}]
  const scanner=jsonc.createScanner(text,true)
  const boundary=previous||item
  scanner.setPosition(boundary.offset+boundary.length)
  if(scanner.scan()===jsonc.SyntaxKind.CommaToken) {
    edits.push({offset:scanner.getTokenOffset(),length:1,content:''})
  } else if(siblings.length>1)invalid()
  // A user has annotated the block itself. Keep it for manual review.
  const raw=text.slice(item.offset,item.offset+item.length)
  if(jsonc.stripComments(raw)!==raw)conflict()
  return jsonc.applyEdits(text,edits)
}
function plan(path,cursor,update,removedKeyHash) {
  const before=current(path)
  const bom=before?.startsWith('\uFEFF')?'\uFEFF':''
  let content=strip(before??'{}')
  const data=parse(content,cursor)
  function edit(keys,value) {
    content=value===undefined ? remove(content,keys)
      : jsonc.applyEdits(content,jsonc.modify(content,keys,value,{}))
  }
  const state=update(data,edit)
  const after=before===null && content==='{}'?null:bom+content
  if(after!==null) {
    if(Buffer.byteLength(after)>4194304)invalid()
    const result=parse(content,cursor)
    // A renamed service or a moved, edited or duplicated hook may still use
    // this grant. Do not delete other grants or report a clean removal.
    if(removedKeyHash && JSON.stringify(result).match(/[a-f0-9]{64}/g)?.some(k=>hash(k)===removedKeyHash))conflict()
  }
  return {path,before,after,state}
}
function apply(plans){
  const done=[]
  try{
    for(const change of plans) {
      const {path,before,after}=change
      if(before===after)continue
      rewrite(path,before,after)
      done.push(change)
    }
  }catch(error){
    for(const {path,before,after} of done.reverse())rewrite(path,after,before)
    throw error
  }
}
function pathFor(root,cursor,external){
  return join(external?dirname(root):root,cursor?'mcp.json':'.claude.json')
}
function prune(plan,created) {
  if(created && plan.after!==null && /^\s*\{\s*\}\s*$/.test(plan.after))plan.after=null
}
export function installJson(root,config,external=false){
  const {id,name,client}=config
  const cursor=client==='cursor'
  if(!regular(root,true))mkdirSync(root,{recursive:true,mode:0o700})
  const entry=JSON.parse(config.entry)
  const mcp=config.eventsOnly?null:plan(pathFor(root,cursor,external),cursor,(obj,edit)=>{
    if(Object.hasOwn(obj,'mcpServers')){
      if(!dictionary(obj.mcpServers))invalid()
      if(Object.hasOwn(obj.mcpServers,name))conflict()
    }
    edit(['mcpServers',name],entry)
    return {createdField:!Object.hasOwn(obj,'mcpServers')}
  })
  const receipt={id,root,name,external,...(mcp?
    {service:digest(entry),newMcp:mcp.before===null,...mcp.state,mcpKeyHash:hash(entry.env.COCLON_CONNECTION)}:
    {eventsOnly:true})}
  const list=mcp?[mcp]:[]
  if(config.hooks){
    const additions=JSON.parse(config.hooks).hooks
    const file=plan(join(root,cursor?'hooks.json':'settings.json'),cursor,(obj,edit)=>{
      if(cursor){
        if(Object.hasOwn(obj,'version') && obj.version!==1)invalid()
        if(!Object.hasOwn(obj,'version'))edit(['version'],1)
      }
      if(Object.hasOwn(obj,'hooks')&&!dictionary(obj.hooks))invalid()
      const info={}
      for(const [event,[item]] of Object.entries(additions)){
        const prior=obj.hooks?.[event]
        if(prior!==undefined&&!Array.isArray(prior))invalid()
        if(prior?.some(x=>digest(x)===digest(item)))conflict()
        edit(['hooks',event,...(prior?[-1]:[])],prior?item:[item])
        info[event]={digest:digest(item),added:prior===undefined}
      }
      const versionBase=cursor&&obj.version===undefined ? digest(obj.hooks??{}) : null
      return {events:info,createdHooks:!obj.hooks,versionBase}
    })
    Object.assign(receipt,file.state,{newHooks:file.before===null})
    if(config.hookToken)receipt.hookKeyHash=hash(config.hookToken)
    list.push(file)
  }
  apply(list)
  return receipt
}
// Validate both installed entries before changing either one. Edit only
// owned handlers, keeping comments, extra hooks and trust untouched.
export function planReminderJson(root,receipt,configure){
  const {client}=receipt
  const cursor=client==='cursor',codex=client==='codex'
  const events=cursor?['beforeSubmitPrompt','stop']:['UserPromptSubmit','Stop']
  const next=structuredClone(receipt)
  const signature=codex?x=>hash(JSON.stringify(x)):digest
  let key
  const change=plan(join(root,client==='claude'?'settings.json':'hooks.json'),cursor,(data,edit)=>{
    if(cursor && data.version!==1)conflict()
    for(const event of events){
      const list=data.hooks?.[event],wanted=codex?receipt.hookHash:receipt.events?.[event]?.digest
      if(!wanted || !Array.isArray(list) || list.filter(x=>signature(x)===wanted).length!==1)conflict()
      const index=list.findIndex(x=>signature(x)===wanted)
      const old=structuredClone(list[index])
      const handler=cursor?old:old.hooks[0]
      const token=handler.command.split(' ').at(-1)
      if((key && key!==token)||(!codex && hash(token)!==receipt.hookKeyHash))conflict()
      key=token
      const [item]=JSON.parse(configure(token).hooks).hooks[event]
      if(!cursor){
        edit(['hooks',event,index],item)
        if(codex)next.hookHash=signature(item)
        else next.events[event].digest=signature(item)
      }else{
        handler.command=item.command
        edit(['hooks',event,index,'command'],handler.command)
        next.events[event].digest=signature(old)
      }
    }
  })
  return {...change,next}
}
export function detachJson(root,receipt,external=false){
  if(receipt.root!==root||external!==receipt.external)conflict()
  if(!regular(root,true)&&!external)return
  const {name,client}=receipt
  const cursor=client==='cursor'
  const mcp=receipt.eventsOnly?null:plan(pathFor(root,cursor,external),cursor,(obj,edit)=>{
    const servers=obj.mcpServers
    if(servers===undefined)return
    if(!dictionary(servers))invalid()
    if(!Object.hasOwn(servers,name))return
    if(digest(servers[name])!==receipt.service)conflict()
    edit(receipt.createdField&&Object.keys(servers).length===1?['mcpServers']:['mcpServers',name],undefined)
  },receipt.mcpKeyHash)
  if(mcp)prune(mcp,receipt.newMcp)
  const plans=mcp?[mcp]:[]
  if(receipt.events){
    const file=plan(join(root,cursor?'hooks.json':'settings.json'),cursor,(obj,edit)=>{
      if(obj.hooks===undefined)return
      if(!dictionary(obj.hooks))invalid()
      for(const [event,info] of Object.entries(receipt.events)) {
        const values=obj.hooks[event]
        if(values===undefined)continue
        if(!Array.isArray(values))invalid()
        const i=values.findIndex(x=>digest(x)===info.digest)
        if(i===-1)continue
        if(values.length===1 && info.added) {
          edit(['hooks',event],undefined)
          delete obj.hooks[event]
        }else {
          edit(['hooks',event,i],undefined)
          values.splice(i,1)
        }
      }
      if(receipt.createdHooks&&!Object.keys(obj.hooks).length)edit(['hooks'],undefined)
      // Other connections may still rely on version 1.
      if(receipt.versionBase&&obj.version===1&&digest(obj.hooks)===receipt.versionBase)edit(['version'],undefined)
    },receipt.hookKeyHash)
    prune(file,receipt.newHooks)
    plans.push(file)
  }
  apply(plans)
}
