// Protocol discovery only. Never creates a chat/thread, calls a model,
// or grants hook trust. No real client settings, API tokens or prompts.
import { spawn,spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, isAbsolute, dirname, basename } from 'node:path'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { strict as assert } from 'node:assert'
import { createLibrary } from '../lib/library.mjs'
import { configuration } from '../lib/connection-config.mjs'
import { installCodex } from '../lib/client-setup.mjs'
const codex=process.argv[2]
assert.ok(codex && isAbsolute(codex),'Pass the absolute path to the installed Codex CLI')
const dir=mkdtempSync(join(tmpdir(),'CoclonDiscovery-'))
const work=join(dir,'work')
const home=join(dir,'client')
const lib=createLibrary(join(dir,'Library'))
const root=process.env.SystemRoot
const env={
  HOME:dir,USERPROFILE:dir,APPDATA:dir,PROGRAMDATA:dir,LOCALAPPDATA:dir,TMP:dir,TEMP:dir,
  CODEX_HOME:home,SystemRoot:root,WINDIR:root,PATH:dirname(process.execPath)+';'+join(root,'System32'),
  COMSPEC:join(root,'System32','cmd.exe'),HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',
  OPENAI_BASE_URL:'http://127.0.0.1:9/v1',NO_COLOR:'1',
}
const options={env,cwd:work,windowsHide:true}
const run=args=>{
  const result=spawnSync(codex,args,{...options,timeout:10000,encoding:'utf8'})
  assert.ok(result.status===0,'Isolated CLI rejected the temporary configuration')
  return result.stdout
}
let proc
try{
  mkdirSync(work)
  mkdirSync(home)
  const configFile=join(home,'config.toml')
  writeFileSync(configFile,'check_for_update_on_startup = false\ncli_auth_credentials_store = "file"\n[analytics]\nenabled = false\n')
  const version=run(['--version']).trim()
  console.log(version)
  const grant=lib.owner('connect',{automatic:true,name:'QA discovery',folder:work,canRead:true,canPropose:true})
  const config=configuration(join(dir,'Library'),grant)
  for(const handlers of Object.values(JSON.parse(config.hooks).hooks))
    assert.equal(handlers[0].hooks[0].async,true)
  installCodex(home,config)
  const list=JSON.parse(run(['mcp','list','--json']))
  assert.ok(list.length===1 && list[0].name===config.name && list[0].enabled)
  console.log('PASS isolated Codex CLI reads installed MCP configuration')
  proc=spawn(codex,['app-server'],{...options,stdio:'pipe'})
  const ended=once(proc,'exit')
  proc.stderr.resume()
  proc.stdin.on('error',()=>{})
  const replies=new Map()
  const lines=createInterface({input:proc.stdout})
  lines.on('line',line=>{
    const reply=JSON.parse(line)
    replies.get(reply.id)?.(reply)
  })
  let seq=0
  const send=msg=>proc.stdin.write(JSON.stringify(msg)+'\n')
  const ask=async(method,params)=>{
    const id=++seq
    const msg=new Promise(resolve=>replies.set(id,resolve))
    let timeout
    const failed=new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error(method+' timed out')),23000)})
    send({method,id,params})
    try{
      const reply=await Promise.race([msg,failed,ended.then(()=>({}))])
      if(!reply.result) throw new Error('Could not check '+method+' '+(reply.error?.code||'closed'))
      return reply.result
    }finally{replies.delete(id);clearTimeout(timeout)}
  }
  await ask('initialize',{clientInfo:{name:'coclon_check',title:'COCLON check',version:'1.11.0'},capabilities:{experimentalApi:true}})
  send({method:'initialized',params:{}})
  const status=await ask('mcpServerStatus/list',{serverName:config.name})
  const service=status.data.find(s=>s.name===config.name)
  assert.ok(service?.tools,'Missing matching server')
  assert.deepEqual(Object.keys(service.tools).sort(),['coclon_list_skills','coclon_propose','coclon_read_skill','coclon_recall'])
  assert.ok(lib.owner('state').links[0].lastSeen>0,'Server not initialized')
  console.log('PASS Codex app-server started our supplied process and discovered all four tools')
  const hooks=await ask('hooks/list',{cwds:[work]})
  const found=JSON.stringify(hooks).toLowerCase()
  assert.ok(found.includes('userpromptsubmit')&&found.includes('stop'),'Hook discovery failed')
  console.log('PASS both hooks discovered by Codex, no trust assigned and no conversation started')
  proc.stdin.end()
  await Promise.race([ended,new Promise(resolve=>setTimeout(resolve,2000).unref())])
}finally{
  if(proc && proc.exitCode===null){const done=once(proc,'exit');proc.kill();await done}
  lib.close()
  assert.equal(dirname(realpathSync.native(dir)),realpathSync.native(tmpdir()))
  assert.match(basename(dir),/^CoclonDiscovery-\w{6}$/)
  await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:200})
}
