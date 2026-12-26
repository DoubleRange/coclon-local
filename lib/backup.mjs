import { randomBytes,randomUUID,scryptSync,createCipheriv,createDecipheriv,createHash } from 'node:crypto'
import { gzipSync,gunzipSync } from 'node:zlib'
import { openSync,fsyncSync,writeFileSync,closeSync,lstatSync,readFileSync,unlinkSync } from 'node:fs'
import { isAbsolute } from 'node:path'

const prefix=Buffer.from('COCLON01')
const limit=128*1024*1024
const fail=message=>{throw Object.assign(new Error(message),{statusCode:400})}
const unreadable=()=>fail('无法打开备份，请核对口令、文件和版本。')
const verify=(args)=>{
  if(typeof args.file!=='string'||!isAbsolute(args.file)||args.file.startsWith('\\\\')||!/\.coclon$/i.test(args.file)||
    args.file.slice(3).includes(':'))fail('请选择本机的 .coclon 备份文件。')
  if(typeof args.password!=='string'||args.password.trim().length<8||args.password.length>256)fail('请输入 8 到 256 个字符的备份口令。')
}
const derive=(password,salt)=>scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024})
function seal(data,password){
  const salt=randomBytes(16),nonce=randomBytes(12),key=derive(password,salt)
  try {
    const cipher=createCipheriv('aes-256-gcm',key,nonce)
    cipher.setAAD(prefix)
    const body=Buffer.concat([cipher.update(gzipSync(data)),cipher.final()])
    return Buffer.concat([prefix,salt,nonce,cipher.getAuthTag(),body])
  }finally{key.fill(0)}
}
function unseal(input,password){
  if(!input.subarray(0,8).equals(prefix)||input.length<53)unreadable()
  const key=derive(password,input.subarray(8,24))
  try {
    const decipher=createDecipheriv('aes-256-gcm',key,input.subarray(24,36))
    decipher.setAAD(prefix)
    decipher.setAuthTag(input.subarray(36,52))
    const packed=Buffer.concat([decipher.update(input.subarray(52)),decipher.final()])
    const data=gunzipSync(packed,{maxOutputLength:limit})
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data))
  }catch{unreadable()}finally{key.fill(0)}
}
const snapshot=({kind,title,body,source,group,when,except,evidence,sources,scenes,subtype,files,status,archivedFrom,updatedAt})=>
  ({kind,title,body,source,group,when,except,evidence,sources,scenes,subtype,files,status,archivedFrom,updatedAt})
function restoredSources(sources) {
  // Older archives have no source array. The store can still reconstruct
  // their first submission from the versions that were actually backed up.
  if (sources===undefined) return {}
  if (!Array.isArray(sources)) unreadable()
  return {sources:sources.map(entry=>{
    if (!entry || typeof entry.source!=='string' || entry.source.length>500 || entry.source.includes('\0') ||
        !Number.isSafeInteger(entry.at) || entry.at<1 || entry.at>253402300799999 ||
        typeof entry.text!=='string' || !entry.text.trim() || entry.text.includes('\0') ||
        Buffer.byteLength(entry.text)>2*1024*1024) unreadable()
    return {source:entry.source,at:entry.at,text:entry.text}
  })}
}
export function backupService(ctx,{attributes,index,newProject,line}) {
  const {sql,get,run,item,atomic}=ctx
  function snapshotData(){
    const projects=ctx.projects().filter(p=>p.id!=='global').map(({id,name})=>({id,name,items:[]}))
    const byId=new Map(projects.map(p=>[p.id,p.items]))
    const prior=sql('SELECT revision,data FROM versions WHERE item_id=? AND revision>? ORDER BY revision LIMIT 1')
    const latest=sql('SELECT data FROM items WHERE id=?')
    let bytes=0
    const append=(array,row)=>{
      bytes+=Buffer.byteLength(row.data)
      if(bytes>limit)fail('含历史的资料超过本版备份上限 128 MB，未创建文件。')
      array.push(snapshot(item(row)))
    }
    for(const row of sql("SELECT id,project_id FROM items WHERE status!='archived' OR paired_id IS NULL ORDER BY rowid").all()) {
      const revisions=[]
      for(let past=prior.get(row.id,0);past;past=prior.get(row.id,past.revision))append(revisions,past)
      append(revisions,latest.get(row.id))
      byId.get(row.project_id).push(revisions)
    }
    return {version:1,created:Date.now(),projects}
  }
  function counts(data){
    if(!data||data.version!==1||!Array.isArray(data.projects)||data.projects.length>10000||!Number.isSafeInteger(data.created))unreadable()
    const info={created:data.created,projects:data.projects.length,records:0,versions:0}
    for(const p of data.projects) {
      if(!p||!Array.isArray(p.items))unreadable()
      line(p.name,80)
      info.records+=p.items.length
      for(const group of p.items){
        if(!Array.isArray(group)||!group.length)unreadable()
        for(const entry of group)restoredSources(entry?.sources)
        info.versions+=group.length-1
      }
    }
    return info
  }
  function backup(args) {
    verify(args)
    const data=atomic(false,snapshotData)
    const bytes=Buffer.from(JSON.stringify(data))
    if(bytes.length>limit)fail('含历史的资料超过本版备份上限 128 MB，未创建文件。')
    const sealed=seal(bytes,args.password)
    let fd
    try{fd=openSync(args.file,'wx',0o600)}
    catch(err){fail(err.code==='EEXIST'?'同名文件已存在，请更换文件名。':'无法创建备份，请选择可写的本机文件夹。')}
    try{
      try {writeFileSync(fd,sealed);fsyncSync(fd)}finally{closeSync(fd)}
      if(!readFileSync(args.file).equals(sealed))throw new Error()
    }catch{
      try{unlinkSync(args.file)}catch{}
      fail('未能完整保存备份，请检查可用空间。')
    }
    return counts(data)
  }
  function load(args) {
    verify(args)
    let input
    try{
      const file=lstatSync(args.file)
      if(!file.isFile()||file.isSymbolicLink()||file.size>limit+1048576)unreadable()
      input=readFileSync(args.file)
    }catch{unreadable()}
    const data=unseal(input,args.password)
    const stamp=createHash('sha256').update(input).digest('hex')
    return {data,info:{...counts(data),stamp}}
  }
  function newName(name){
    const head=Array.from(name).slice(0,34).join('')
    for(let i=1;i<=10000;i++) {
      const candidate=head+'（恢复'+(i===1?'':' '+i)+'）'
      if(!get('SELECT 1 FROM projects WHERE name_key=?',candidate.normalize('NFKC').toLowerCase()))return candidate
    }
    fail('重名项目过多，请整理后再试。')
  }
  function restore(args) {
    const {data,info}=load(args)
    if(args.confirm!==true||args.stamp!==info.stamp)fail('请重新预览要恢复的文件。')
    return atomic(true,()=>{
      let first=''
      for(const p of data.projects) {
        const projectId=newProject(newName(p.name)).id
        if(!first)first=projectId
        for(const revisions of p.items){
          const id=randomUUID()
          const records=revisions.map((entry,i)=>{
            if(!entry || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt<=0 || entry.updatedAt>253402300799999 ||
              !['active','pending','archived'].includes(entry.status))unreadable()
            if(entry.status==='archived' && !['active','pending'].includes(entry.archivedFrom))unreadable()
            const safe=ctx.fields({...entry,externalKey:''})
            const attrs=attributes({...entry,scope:'private'})
            return {...safe,...attrs,...restoredSources(entry.sources),id,projectId,status:entry.status,updatedAt:entry.updatedAt,revision:i+1,
              ...(entry.status==='archived'?{archivedFrom:entry.archivedFrom}:{})}
          })
          const v=records.pop()
          run('INSERT INTO items VALUES(?,?,?,?,?,?,?,?,NULL,NULL,NULL)',id,projectId,v.kind,v.status,v.revision,
            v.updatedAt,ctx.digest(v),JSON.stringify(v))
          for(const old of records) run('INSERT INTO versions VALUES(?,?,?,NULL,NULL,NULL)',id,old.revision,JSON.stringify(old))
          run('INSERT INTO events(item_id,project_id,title,action,source,at) VALUES (?,?,?,?,?,?)',
            id,projectId,v.title,'recover',v.source,Date.now())
          index(v,'recover')
        }
      }
      return {...info,projectId:first}
    })
  }
  return {backup,inspect:args=>load(args).info,restore}
}
