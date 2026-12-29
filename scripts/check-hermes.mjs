// Run with the absolute path to a local Hermes CLI, e.g.
// node --disable-warning=ExperimentalWarning scripts/check-hermes.mjs <path-to-hermes.exe> [--context]
// Only synthetic prompts, a temporary HERMES_HOME and a loopback model are used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import {checkContextReader} from './check-context-reader.mjs'
const contextOnly=process.argv[3]==='--context'

const cli = process.argv[2]
assert(cli && isAbsolute(cli), 'Supply the absolute path to hermes.exe')
const trials=fileURLToPath(new URL('../.local/hermes/',import.meta.url))
mkdirSync(trials,{recursive:true})
const dir = mkdtempSync(join(trials,'Coclon Hermes 试验-'))
const home = join(dir,'Library'), root = join(home,'test-hermes'), work = join(dir,'短片 & 音乐')
mkdirSync(work)
const prompt = '以后剪辑短片时，我偏好自然的现场声。'
const edited = '短片保留自然的现场声，人物对白除外。'
const privateReply = '我喜欢暖色的画面。'
let calls = []
const server = createServer(async (req, res)=>{
  res.setHeader('Content-Type','application/json')
  if (!req.url.endsWith('/chat/completions')) {
    res.end(JSON.stringify({object:'list',data:[{id:'gpt-4o',object:'model'}]}))
    return
  }
  let wire = ''
  req.setEncoding('utf8')
  for await(const part of req) wire += part
  const data=JSON.parse(wire)
  const tools=(data.tools||[]).map(t=>t.function?.name || '')
  const recall=tools.find(t=>t.endsWith('coclon_recall'))
  const result = data.messages.findLast(m=>m.role==='tool')
  const invoke = !!recall && !result
  calls.push({tools,result})
  const obj={id:'chatcmpl-local',created:Math.floor(Date.now()/1000),model:'gpt-4o'}
  const msg = {role:'assistant',content:invoke ? null : privateReply}
  if (invoke) msg.tool_calls=[{id:'call_test',type:'function',function:{name:recall,arguments:JSON.stringify({query:contextOnly?'帮我检索文献':'短片现场声'})}}]
  const finish = invoke ? 'tool_calls':'stop'
  if (data.stream) {
    res.setHeader('Content-Type','text/event-stream')
    if (invoke) msg.tool_calls[0].index=0
    for (const [delta,reason] of [[msg,null],[{},finish]]) {
      const frame={...obj,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:reason}]}
      res.write('data: '+JSON.stringify(frame)+'\n\n')
    }
    res.end('data: [DONE]\n\n')
  } else {
    res.end(JSON.stringify({...obj,object:'chat.completion',choices:[{index:0,message:msg,finish_reason:finish}],
      usage:{prompt_tokens:10,completion_tokens:8,total_tokens:18}}))
  }
})
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
  ['SYSTEMROOT','WINDIR','SYSTEMDRIVE','PATHEXT','PATH','COMSPEC','PROGRAMFILES','PROGRAMFILES(X86)'].includes(key.toUpperCase())))
Object.assign(env, {
  HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,TMP:dir,TEMP:dir,
  HERMES_HOME:root,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',HERMES_NONINTERACTIVE:'1',
  HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',NO_PROXY:'localhost,127.0.0.1',
})
const bridge = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',
  fileURLToPath(new URL('../bin/desktop.mjs',import.meta.url)), home],
  {env:{...env, COCLON_ISOLATED:'1'},cwd:dir,windowsHide:true,stdio:'pipe'})
const closed=once(bridge,'close')
const replies=createInterface({input:bridge.stdout})[Symbol.asyncIterator]()
async function owner(op,args={}) {
  bridge.stdin.write(JSON.stringify({op,args})+'\n')
  const response=await replies.next()
  assert(!response.done, 'Desktop bridge closed')
  const message=JSON.parse(response.value)
  assert(message.ok, op+' failed')
  return message.value
}
async function run(text,cwd=work) {
  calls=[]
  const args=['chat','-Q','--oneshot','-q',text,'--provider','custom','--base-url',
    'http://127.0.0.1:'+server.address().port+'/v1','--model','gpt-4o','--api-key','synthetic-local',
    '--max-turns','4','--run-budget','45','--ignore-rules']
  const child=spawn(cli,args,{env,cwd,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:90000})
  let output=''
  for (const stream of [child.stdout,child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data',s=>{output=(output+s).slice(-6000)})
  }
  const [status]=await once(child,'exit')
  console.log('CLI status, calls, observed tool counts',status,calls.length,calls.map(x=>x.tools.length))
  assert.equal(status,0)
  assert(calls.length>0,'No requests made to loopback provider')
  assert(output.includes(privateReply),'Hermes did not return our simulated answer')
  return calls.find(x=>x.result)?.result?.content
}
try {
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  env.OPENAI_API_KEY='synthetic-local'
  env.OPENAI_BASE_URL='http://127.0.0.1:'+server.address().port+'/v1'
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'config.yaml'),'model:\n  default: gpt-4o\n  provider: custom\n  base_url: '+env.OPENAI_BASE_URL+'\ngateway:\n  unmanaged_idle_exit_seconds: 3\ntools:\n  tool_search:\n    enabled: "off"\n')
  if(contextOnly){
    await checkContextReader(owner,'hermes',async query=>{
      const content=await run(query)
      assert.ok(calls.some(c=>c.tools.some(t=>t.endsWith('coclon_recall'))))
      assert.ok(!calls.some(c=>c.tools.some(t=>t.endsWith('coclon_propose'))))
      // Hermes marks external data with an <untrusted_tool_result> wrapper.
      const extract=value=>{
        if(typeof value==='string'){
          if(value.startsWith('<untrusted_tool_result '))value=value.slice(value.indexOf('{'),value.lastIndexOf('}')+1)
          try{return extract(JSON.parse(value))}catch{return null}
        }
        if(value && typeof value==='object'){
          if(Array.isArray(value.items))return value.items
          for(const child of Object.values(value)){
            const hit=extract(child)
            if(hit)return hit
          }
        }
        return null
      }
      const items=extract(content)
      assert.ok(items)
      return items
    })
  }else await checkCombined()
} finally {
  server.close()
  bridge.stdin.end()
  await closed
  await delay(8500)
  assert.equal(dirname(realpathSync.native(dir)),realpathSync.native(trials))
  await rm(dir,{recursive:true,force:true,maxRetries:15,retryDelay:200})
}

async function checkCombined(){
  const grant=await owner('connect',{name:'Hermes Agent',client:'hermes',automatic:true,canRead:true,canPropose:true,folder:work})
  assert.equal(grant.root,root)
  await owner('installClient',{id:grant.id,root,confirm:true})
  const first=await run(prompt)
  const pending=await owner('list',{status:'pending'})
  const link=(await owner('state')).links[0]
  assert(link.lastHook && link.lastSeen && link.installed)
  assert.equal(calls.flatMap(x=>x.tools).filter(t=>t.endsWith('__coclon_recall')).length,2)
  assert.equal(pending.count,1,'Expected one suggestion from the real CLI')
  assert.equal((await owner('detail',{id:pending.items[0].id})).body,prompt)
  assert(first && !first.includes(prompt) && !first.includes(edited),'Expected only hidden pending content')
  console.log('PASS real Hermes CLI submitted just the human input and recalled no pending content')
  await delay(1300)
  const alert=(await owner('tick',{allowAlert:true})).alert
  assert.equal(alert?.id,pending.items[0].id,'Turn completion did not schedule an alert')
  assert(!alert.preview)
  const row=pending.items[0]
  console.log('PASS real Hermes turn ended and the private reminder is ready')
  const saved=await owner('decide',{id:row.id,revision:row.revision,action:'approve',scope:'agents',changes:{body:edited}})
  const second=await run('请查询短片的声音要求。')
  assert(second?.includes(edited) && !second.includes(prompt))
  console.log('PASS real Hermes MCP tool returned only the approved revision')
  await owner('decide',{id:saved.id,revision:saved.revision,action:'undo'})
  const outside=await run('以后做视频时，我一向喜欢温暖的画面。', dir)
  assert(outside && !outside.includes(edited))
  assert.equal((await owner('list',{status:'pending'})).count,1)
  console.log('PASS undo and outside-directory isolation')
  await owner('detachClient',{id:grant.id,confirm:true})
  await owner('revoke',{id:grant.id})
  await delay(8000) // allow the isolated Hermes session gateway to idle out
  const last=await run('以后剪辑短片时，我偏好清亮的音色。')
  assert(!last && !calls.some(x=>x.tools.some(t=>t.includes('coclon'))))
  assert.equal((await owner('list',{status:'pending'})).count,1)
  console.log('PASS detach removed both the plugin and the MCP connection')
}
