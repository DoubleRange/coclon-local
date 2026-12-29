// Windows Cursor CLI smoke test. Only local, synthetic sessions.
// Usage: node scripts/check-cursor.mjs <official extracted dist-package folder> [--context]
import {createServer,connect} from 'node:net'
import http from 'node:http'
import h2 from 'node:http2'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,rmSync,realpathSync,existsSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {join,dirname,basename,resolve} from 'node:path'
import {once} from 'node:events'
import {setTimeout as wait} from 'node:timers/promises'
import {gunzipSync} from 'node:zlib'
import {checkContextReader} from './check-context-reader.mjs'
const contextOnly=process.argv[3]==='--context'

const distribution=resolve(process.argv[2]||'.local/cursor/dist-package')
assert.ok(existsSync(join(distribution,'node.exe'))&&existsSync(join(distribution,'index.js')),'Pass the extracted Cursor Windows CLI folder')
const dir=mkdtempSync(join(tmpdir(),'Coclon-Cursor-'))
const work=join(dir,'试验 & 剪辑'),outside=join(dir,'other'),lib=join(dir,'library')
const home=join(lib,'test-cursor')
for (const path of [home,work,outside])mkdirSync(path,{recursive:true})
const sys=process.env.SystemRoot
const env={
  HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,PROGRAMDATA:home,TMP:home,TEMP:home,
  XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_CACHE_HOME:home,
  HOMEDRIVE:home.slice(0,2),HOMEPATH:home.slice(2),
  SystemRoot:sys,WINDIR:sys,SystemDrive:sys.slice(0,2),COMSPEC:join(sys,'System32','cmd.exe'),
  PATH:[join(sys,'System32'),join(sys,'System32','WindowsPowerShell','v1.0'),join(process.env.ProgramFiles,'PowerShell','7'),join(process.env.ProgramFiles,'Git','cmd')].join(';'),
  PATHEXT:'.COM;.EXE;.BAT;.CMD',ProgramFiles:process.env.ProgramFiles,
  NO_COLOR:'1',CURSOR_INVOKED_AS:'cursor-agent.cmd',CURSOR_DISABLE_AUTO_UPDATE:'1',DO_NOT_TRACK:'1',
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0',
}
const text='以后拍摄短片时，我喜欢自然光。'
const edited='短片外景保留自然光，室内灯光除外。'
let prompt,connection,answer,detached=false
const bridge=spawn(process.execPath,['--disable-warning=ExperimentalWarning',fileURLToPath(new URL('../bin/desktop.mjs',import.meta.url)),lib],{env:{...env,COCLON_ISOLATED:'1'},cwd:dir,windowsHide:true})
const replies=createInterface({input:bridge.stdout})[Symbol.asyncIterator]()
async function owner(op,args={}){
  bridge.stdin.write(JSON.stringify({op,args})+'\n')
  const reply=JSON.parse((await replies.next()).value)
  assert.ok(reply.ok,op)
  return reply.value
}
async function cli(cwd,...args){
  const proc=spawn(join(distribution,'node.exe'),[join(distribution,'index.js'),...args],{env,cwd,windowsHide:true,timeout:40000})
  let out=''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data',chunk=>{out+=chunk})
  proc.stderr.resume()
  proc.stdin.end()
  const [code]=await once(proc,'close')
  assert.equal(code,0,'Cursor command did not complete')
  return out
}
const bytes=x=>Buffer.from(x)
const glue=(...args)=>Buffer.concat(args.map(bytes))
function variable(n) {
  const a=[]
  do { a.push(n>=128?(n&127)|128:n);n>>>=7 }while(n)
  return bytes(a)
}
const field=(key,val)=>glue(variable(key*8+2),variable(bytes(val).length),val)
const pack=(f,n=0)=>{const h=Buffer.alloc(5);h[0]=n;h.writeUInt32BE(f.length,1);return glue(h,f)}
const model=glue(field(1,'auto'),field(3,'auto'),field(4,'auto'))
const mock=http.createServer((req,res)=>{
  const path=req.url
  const type=req.headers['content-type']||'application/json'
  const msg=path==='/auth/exchange_user_api_key'?'{"accessToken":"local-example","expiresIn":3600}':
    /GetUsableModels|GetDefaultModelForCli/.test(path)?field(1,model):type.includes('json')?'{}':''
  req.resume()
  res.writeHead(200,{'Content-Type':type})
  res.end(msg)
})
// Read just the Connect envelopes and protobuf fields used by this local fixture.
function pick(data,fieldId){
  let pos=0
  function number(){
    let value=0
    for(let shift=0;pos<data.length&&shift<70;shift+=7){
      const n=data[pos++]
      value+=(n&127)*2**shift
      if(n<128)return value
    }
    throw new Error('Incomplete message')
  }
  while(pos<data.length){
    const k=number()
    if(k%8===0){number();continue}
    if(k%8===1){pos+=8;continue}
    if(k%8===5){pos+=4;continue}
    if(k%8!==2)return
    const n=number()
    if(k>>3===fieldId)return data.subarray(pos,pos+n)
    pos+=n
  }
}
const stream=h2.createServer()
stream.on('sessionError',()=>{})
stream.on('stream',(s,headers)=>{
  s.on('error',()=>{})
  s.respond({':status':200,'content-type':headers['content-type']})
  if(headers[':path']!=='/agent.v1.AgentService/Run')return s.end()
  const service=connection
  const arg=field(2,glue(field(1,'query'),field(2,field(3,contextOnly?prompt:'自然光'))))
  const actions=[
    [27,field(1,field(7,glue(field(1,prompt),field(4,'qa'),field(5,'test'))))],
    [36,field(1,service)],
    [11,glue(field(1,service+'-coclon_recall'),arg,field(3,'recall'),field(4,service),field(5,'coclon_recall'),field(9,service))],
    [27,field(1,field(11,glue(field(1,'completed'),field(3,'qa'),field(4,'test'))))],
  ]
  if(detached)actions.splice(2,1)
  let sent=0,buffer=Buffer.alloc(0)
  s.on('data',chunk=>{
    buffer=glue(buffer,chunk)
    while(buffer.length>=5){
      const end=5+buffer.readUInt32BE(1)
      if(end>buffer.length)return
      const data=buffer[0]===1?gunzipSync(buffer.subarray(5,end)):buffer.subarray(5,end)
      buffer=buffer.subarray(end)
      if(sent>actions.length)return
      if(sent){
        const tag=actions[sent-1][0]
        const exec=pick(data,2)
        const result=exec&&pick(exec,tag)
        if(!result)continue
        if(tag===36)assert.equal(result.includes(bytes(connection+'-coclon_recall')),!detached)
        if(tag===36 && contextOnly)assert.ok(!result.includes(bytes(connection+'-coclon_propose')))
        if(tag===11)answer=result
      }
      if(sent<actions.length){
        const [tag,payload]=actions[sent++]
        s.write(pack(field(2,glue([8,sent],field(15,'test'+sent),field(tag,payload)))))
      }else{
        sent++
        s.write(pack(field(1,field(1,field(1,'local-test-done')))))
        s.write(pack(field(1,field(14,[]))))
        s.end(pack(bytes('{}'),2))
      }
    }
  })
})
const sockets=new Set()
function track(socket){
  sockets.add(socket)
  socket.on('close',()=>sockets.delete(socket))
  socket.on('error',()=>socket.destroy())
}
mock.listen(0,'127.0.0.1')
stream.listen(0,'127.0.0.1')
const server=createServer(socket=>{
  track(socket)
  socket.once('data',chunk=>{
    const app=chunk.subarray(0,3).toString()==='PRI'?stream:mock
    const local=connect(app.address().port,'127.0.0.1')
    track(local)
    socket.on('close',()=>local.destroy())
    local.on('close',()=>socket.destroy())
    local.write(chunk)
    socket.pipe(local).pipe(socket)
  })
})
server.listen(0,'127.0.0.1')

await once(server,'listening')
env.CURSOR_API_ENDPOINT='http://127.0.0.1:'+server.address().port
env.CURSOR_API_KEY='local-test'
async function turn(cwd,message) {
  prompt=message
  answer=undefined
  // All permissions here apply only to the disposable CLI process, local endpoint,
  // synthetic profile and empty workspace. The fixture only requests a read.
  const output=await cli(cwd,'--endpoint',env.CURSOR_API_ENDPOINT,'-p','--force','--trust','--approve-mcps','--output-format','stream-json',message)
  assert.ok(output.includes('local-test-done'))
  if(detached)return
  const payload=pick(answer,1)
  assert.ok(payload,'coclon_recall did not succeed')
  const result=payload.toString('utf8')
  return JSON.parse(result.slice(result.indexOf('{"items":'),result.lastIndexOf('}')+1)).items
}
try{
  console.log('Cursor CLI', (await cli(work,'--version')).trim())
  if(contextOnly){
    mkdirSync(join(home,'.cursor'),{recursive:true})
    writeFileSync(join(home,'.cursor','mcp.json'),'{"mcpServers":{}}')
    await checkContextReader(owner,'cursor',(query,name)=>{
      connection=name
      return turn(work,query)
    })
  }else await checkCombined()
}finally{
  for(const sock of sockets)sock.destroy()
  for(const app of [server,mock,stream])app.close()
  const closed=once(bridge,'exit')
  bridge.stdin.end()
  await closed
  assert.equal(dirname(realpathSync.native(dir)),realpathSync.native(tmpdir()))
  assert.match(basename(dir),/^Coclon-Cursor-[A-Za-z0-9]{6}$/)
  rmSync(dir,{recursive:true,force:true,maxRetries:7,retryDelay:160})
}
async function checkCombined(){
  const config=await owner('connect',{client:'cursor',name:'Cursor',folder:work,automatic:true,canRead:true,canPropose:true})
  connection=config.name
  const setup={id:config.id,root:config.root,confirm:true}
  assert.equal(config.root,join(home,'.cursor'))
  await owner('installClient',setup)
  const tools=await cli(work,'--approve-mcps','mcp','list-tools',connection)
  for(const name of ['list_skills','propose','read_skill','recall'])assert.ok(tools.includes('coclon_'+name))
  assert.deepEqual(await turn(outside,text),[])
  assert.equal((await owner('list',{status:'pending'})).count,0)
  console.log('PASS four tools and excluded workspace')
  assert.deepEqual(await turn(work,text),[])
  const pending=await owner('list',{status:'pending'})
  assert.equal(pending.count,1)
  const row=pending.items[0]
  assert.equal((await owner('detail',{id:row.id})).body,text)
  const deadline=Date.now()+6000
  let alert
  while(!(alert=(await owner('tick',{allowAlert:true})).alert)){
    assert.ok(Date.now()<deadline,'No prompt-end reminder')
    await wait(100)
  }
  assert.equal(alert.id,row.id)
  assert.ok(!alert.preview)
  console.log('PASS beforeSubmitPrompt, stop, private reminder and pending isolation')
  const approved=await owner('decide',{id:row.id,revision:row.revision,action:'approve',scope:'agents',changes:{body:edited}})
  const items=await turn(work,'请查询外景光线偏好。')
  assert.equal(items.length,1)
  assert.equal(items[0].body,edited)
  assert.ok(!JSON.stringify(items).includes(text)&&!('evidence' in items[0]))
  await owner('decide',{id:row.id,revision:approved.revision,action:'undo'})
  assert.deepEqual(await turn(work,'再查一次光线要求。'),[])
  console.log('PASS Cursor MCP execution, edited approval and undo')
  await owner('detachClient',setup)
  await owner('revoke',{id:config.id})
  detached=true
  await turn(work,'以后拍短片时，我更喜欢逆光。')
  assert.equal((await owner('state')).links.length,0)
  assert.equal((await owner('list',{status:'pending'})).count,1)
  console.log('PASS detach and reload')
}
