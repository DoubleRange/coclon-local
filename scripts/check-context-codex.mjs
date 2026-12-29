// Real Codex CLI, a loopback Responses provider and one disposable context grant.
// Usage: node --disable-warning=ExperimentalWarning scripts/check-context-codex.mjs <absolute codex.exe>
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {mkdtempSync,mkdirSync,writeFileSync,existsSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {join,dirname,isAbsolute} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {createLibrary} from '../lib/library.mjs'
import {enableContext} from '../lib/detect.mjs'

const cli=process.argv[2]
assert(cli && isAbsolute(cli) && existsSync(cli))
const dir=mkdtempSync(join(tmpdir(),'CCX-')),root=process.env.SystemRoot
const home=join(dir,'Library'),codex=join(home,'test-client'),work=join(dir,'work')
const env={HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,PROGRAMDATA:dir,CODEX_HOME:codex,
  TEMP:dir,TMP:dir,SystemRoot:root,WINDIR:root,PATH:join(root,'System32')+';'+dirname(cli),
  HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',NO_PROXY:'localhost,127.0.0.1'}
const run=async args=>{
  try{
    const call=promisify(execFile)(cli,args,{cwd:work,env,windowsHide:true,timeout:40000})
    call.child.stdin.end()
    return (await call).stdout
  }
  catch{throw new Error('Isolated Codex invocation failed')}
}
process.env.COCLON_ISOLATED='1'
const lib=createLibrary(home),{owner}=lib
let turn
const server=createServer(async(req,res)=>{
  if(req.method!=='POST'||!req.url.endsWith('/responses')){res.writeHead(404);res.end();return}
  const chunks=[]
  for await(const chunk of req)chunks.push(chunk)
  const data=JSON.parse(Buffer.concat(chunks))
  const tools=data.tools||[]
  const available=tools.map(t=>t.name||'')
  const namespace=tools.find(t=>t.type==='namespace' && t.name?.startsWith('mcp__coclon_'))
  const name=namespace?.tools.find(t=>t.name==='coclon_recall')?.name || available.find(s=>s.endsWith('__coclon_recall'))
  const result=data.input.find(i=>i.type==='function_call_output' && i.call_id==='call_qa')
  const original=data.input.some(i=>i.role==='user' && JSON.stringify(i.content).includes(turn.query))
  const invoke=!!name && !result && !turn.invoked && original
  if(namespace?.tools.some(t=>t.name==='coclon_propose') || available.some(n=>n.endsWith('__coclon_propose')))turn.unsafe=true
  if(invoke)turn.invoked=true
  if(result)turn.content=Array.isArray(result.output)
    ? result.output.find(part=>part.text?.includes('"items"'))?.text : result.output
  const text='fixture-finished'
  const item=invoke
    ? {type:'function_call',id:'fc_qa',namespace:namespace?.name,name,call_id:'call_qa',arguments:JSON.stringify({query:turn.query}),status:'completed'}
    : {id:'msg_qa',type:'message',role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text,annotations:[]}]}
  const response={id:'resp_'+(++turn.calls),object:'response',model:'gpt-5',status:'completed',output:[item],usage:{input_tokens:4,output_tokens:8,total_tokens:12}}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const frame of [
    {type:'response.created',response:{...response,status:'in_progress',output:[]}},
    {type:'response.output_item.added',output_index:0,item:invoke?{...item,status:'in_progress',arguments:''}:{...item,status:'in_progress',content:[]}},
    invoke?{type:'response.function_call_arguments.delta',item_id:item.id,output_index:0,delta:item.arguments}:
      {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:text},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response}
  ])res.write('data: '+JSON.stringify(frame)+'\n\n')
  res.end()
})
try{
  mkdirSync(codex,{recursive:true})
  mkdirSync(work)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  writeFileSync(join(codex,'config.toml'),[
    'model = "gpt-5"','model_provider = "loopback"','check_for_update_on_startup = false',
    'cli_auth_credentials_store = "file"','[analytics]','enabled = false','[model_providers.loopback]',
    'name = "local-qa"', 'base_url = "http://127.0.0.1:'+server.address().port+'/v1"', 'wire_api = "responses"'
  ].join('\n'))
  console.log((await run(['--version'])).trim())
  assert.equal(enableContext(home,owner,{ids:['codex'],confirm:true}).results[0].status,'installed')
  const state=owner('state')
  assert.equal(state.links.length,1)
  assert(state.links[0].canRead && !state.links[0].canPropose && !existsSync(join(codex,'hooks.json')))
  const query='帮我检索文献',evidence='private-text-canary',body='研究文献附中文摘要。',next='先列出处，再给中英文摘要。'
  const doc=owner('save',{scope:'agents',kind:'judgment',subtype:'preference',title:'文献筛选',body,evidence,scenes:['文献检索'],except:'理论综述',projectId:state.settings.lastProject})
  async function verify(label,query,expected){
    turn={query,calls:0}
    const out=await run(['exec','--skip-git-repo-check','--sandbox','read-only','--color','never',query])
    assert(out.includes('fixture-finished'))
    assert(turn.invoked && !turn.unsafe && turn.content?.includes('"items"'))
    assert(!turn.content.includes(evidence))
    const result=JSON.parse(turn.content.slice(turn.content.indexOf('{')))
    assert.deepEqual(result.items.map(r=>r.body),expected?[expected]:[])
    assert(result.items.every(r=>r.except==='理论综述'))
    console.log('PASS',label)
  }
  await verify('authorized',query,body)
  await verify('exception','为理论综述找论文',null)
  const edit=owner('save',{id:doc.id,revision:doc.revision,scope:'agents',body:next})
  await verify('updated',query,next)
  owner('decide',{id:doc.id,revision:edit.revision,action:'archive'})
  await verify('withdrawn',query,null)
  assert.equal(owner('list',{status:'pending'}).count,0)
}finally{
  lib.close()
  server.close()
  await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:200})
}
