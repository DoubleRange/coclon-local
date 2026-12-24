// A real, isolated CLI against a fixed loopback Responses server. No user
// credentials, hooks, MCP, tool calls, stored chats or external provider.
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,realpathSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {tmpdir} from 'node:os'
import {join,dirname,isAbsolute,basename} from 'node:path'
import {createLibrary} from '../lib/library.mjs'
import {desktopRecent} from '../lib/recent.mjs'

const cli=process.argv[2]
assert(cli && isAbsolute(cli))
const dir=mkdtempSync(join(tmpdir(),'CoclonLocal-')),root=process.env.SystemRoot
const home=join(dir,'Library'),codex=join(home,'test-client'),work=join(dir,'work')
mkdirSync(join(codex,'sessions'),{recursive:true})
mkdirSync(work)
process.env.COCLON_ISOLATED='1'
const lib=createLibrary(home),recent=desktopRecent(home,lib)
const prompt='请记住我叫小周',reply='已收到这条消息。'
let calls=0
const server=createServer(async(req,res)=>{
  for await(const chunk of req){ /* discard the isolated request */ }
  if(req.method!=='POST'||!req.url.endsWith('/responses')){res.writeHead(404);res.end();return}
  calls++
  const item={id:'msg_1',type:'message',role:'assistant',phase:'final_answer',status:'completed',content:[{type:'output_text',text:reply,annotations:[]}]}
  const response={id:'resp_1',object:'response',model:'gpt-5',status:'completed',output:[item],usage:{input_tokens:4,output_tokens:8,total_tokens:12}}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const frame of [
    {type:'response.created',response:{...response,status:'in_progress',output:[]}},
    {type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}},
    {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:reply},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.completed',response}
  ])res.write('data: '+JSON.stringify(frame)+'\n\n')
  res.end()
})
try{
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=server.address().port
  writeFileSync(join(codex,'config.toml'),[
    'model = "gpt-5"','model_provider = "loopback"','check_for_update_on_startup = false',
    'cli_auth_credentials_store = "file"','[analytics]','enabled = false','[model_providers.loopback]',
    'name = "local-qa"', 'base_url = "http://127.0.0.1:'+port+'/v1"', 'wire_api = "responses"'
  ].join('\n'))
  recent.enable(true)
  const env={HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,APPDATA:dir,PROGRAMDATA:dir,CODEX_HOME:codex,
    TEMP:dir,TMP:dir,SystemRoot:root,WINDIR:root,PATH:join(root,'System32')+';'+dirname(cli),
    HTTP_PROXY:'http://127.0.0.1:9',HTTPS_PROXY:'http://127.0.0.1:9',NO_PROXY:'localhost,127.0.0.1'}
  const child=spawn(cli,['exec','--skip-git-repo-check','--sandbox','read-only','--color','never',prompt],
    {cwd:work,env,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:36000})
  let output=''
  child.stdout.setEncoding('utf8').on('data',s=>{output+=s})
  child.stderr.resume()
  const [status]=await once(child,'close')
  assert.equal(status,0,'Isolated Codex did not complete')
  assert(calls>=1 && output.includes(reply))
  await delay(650)
  const last=recent.read()
  assert.equal(last.input,prompt)
  assert.equal(last.reply,reply)
  const alert=lib.owner('tick',{allowAlert:true}).alert
  assert.equal(alert?.subtype,'profile')
  assert.ok(!alert.preview && !existsSync(join(codex,'hooks.json')))
  console.log('PASS Codex CLI, local input and final answer, private reminder, no hooks or model tools')
}finally{
  recent.close();lib.close();server.close()
  assert.equal(dirname(realpathSync.native(dir)),realpathSync.native(tmpdir()))
  assert.match(basename(dir),/^CoclonLocal-\w{6}$/)
  await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:200})
}
