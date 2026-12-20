// The owner application is the only caller. Discovery never reads file contents.
import {createHash} from 'node:crypto'
import {closeSync,fstatSync,lstatSync,openSync,readdirSync,readSync,realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {target} from './clients.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const canonical=p=>process.platform==='win32'?p.toLowerCase():p
const local=p=>p && isAbsolute(p) && !/^[\\/]{2}/.test(p) && dirname(resolve(p))!==resolve(p)
const labels={codex:'Codex',claude:'Claude Code',cursor:'Cursor',hermes:'Hermes Agent',dsh:'DeepSeek Harness'}
const allowedName=name=>name && !name.startsWith('.') && !/[\p{Cc}\p{Cf}]/u.test(name)
const revision=(id,stat)=>hash([id,stat.size,stat.mtimeNs,stat.ctimeNs,stat.ino].join(':'))

function roots(home,workspaces){
  const isolated=process.env.COCLON_ISOLATED==='1'
  const user=isolated?join(home,'test-user'):homedir()
  const result=new Map()
  function add(parent,source,depth=1){
    if(!local(parent))return
    const root=resolve(parent,'skills'),key=canonical(root)
    if(!result.has(key))result.set(key,{root,source,depth})
  }
  for(const [id,source] of Object.entries(labels)){
    try {add(target(home,id).root,source,id==='hermes'?2:1)}catch{}
  }
  add(join(user,'.hermes'),labels.hermes,2)
  add(join(user,'.agents'),'Agent 通用')
  for(const folder of new Set(workspaces.filter(local))){
    for(const [name,source] of Object.entries({...labels,agents:'Agent 通用'}))
      add(join(folder,'.'+name),source+' · 工作区',name==='hermes'?2:1)
  }
  return result.values()
}

// Do not follow a linked root, nested junction, or a linked SKILL.md.
function directory(path){
  try {
    for(let dir=path;dirname(dir)!==dir;dir=dirname(dir)){
      if(!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())return false
    }
    return canonical(realpathSync.native(path))===canonical(path)
  }catch{return false}
}
export function scanSkills(home,workspaces=[]){
  const found=[],seen=new Set()
  let budget=4096,partial=false
  function visit(parent,source,depth){
    if(!directory(parent))return
    let children
    try{children=readdirSync(parent,{withFileTypes:true})}catch{partial=true;return}
    for(const entry of children){
      if(!entry.isDirectory() || !allowedName(entry.name))continue
      if(--budget<0 || found.length>=1024){partial=true;return}
      try{
        const dir=join(parent,entry.name)
        if(!directory(dir))continue
        const path=join(dir,'SKILL.md')
        const stat=lstatSync(path,{throwIfNoEntry:false,bigint:true})
        if(!stat && depth>1){visit(dir,source,depth-1);continue}
        if(!stat?.isFile() || stat.nlink!==1n || stat.size<=0n || stat.size>2097152n)continue
        const id=hash(canonical(path))
        if(seen.has(id))continue
        seen.add(id)
        const stamp=revision(id,stat)
        found.push({id,stamp,path,source,name:basename(dir),modified:Number(stat.mtimeMs)})
      }catch{partial=true}
    }
  }
  for(const {root,source,depth} of roots(home,workspaces))visit(root,source,depth)
  found.sort((a,b)=>b.modified-a.modified || a.name.localeCompare(b.name))
  return {found,partial}
}

// Only on an explicit import. The file must still be the exact bytes previewed.
export function matchesPreview(skill,body){
  if(typeof body!=='string' || !body.trim() || body.includes('\0'))return false
  let fd
  try{
    fd=openSync(skill.path,'r')
    const info=fstatSync(fd,{bigint:true})
    if(!info.isFile() || info.nlink!==1n || revision(skill.id,info)!==skill.stamp)return false
    const bytes=Buffer.alloc(Number(info.size))
    return readSync(fd,bytes,0,bytes.length,0)===bytes.length && bytes.equals(Buffer.from(body)) &&
      revision(skill.id,fstatSync(fd,{bigint:true}))===skill.stamp
  }catch{return false}
  finally{if(fd!==undefined)closeSync(fd)}
}
