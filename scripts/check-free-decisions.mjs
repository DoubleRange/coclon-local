// Windows-only. Exercise the DEV desktop client without an account or provider.
// The server below queues synthetic responses and checks every request in order.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline'

const api='/v1/local-decisions',reserve=api+'/reserve',scope='local:retention:decide'
const token='cd1_'+'b'.repeat(43),proof='c'.repeat(43)
const quota=remaining=>({scope,daily:3,remaining,retryAfterMs:remaining===0?60000:0})
const plan=[]
let error
const server=createServer(async(req,res)=>{
  try{
    const next=plan.shift()
    assert.ok(next,'unexpected request '+req.method+' '+req.url)
    assert.equal(req.url,next.path)
    assert.equal(req.method,next.method)
    assert.equal(req.headers.authorization,next.path.startsWith(api)?'Bearer '+token:undefined)
    req.setEncoding('utf8')
    let data=''
    for await(const chunk of req)data+=chunk
    assert.deepEqual(data?JSON.parse(data):undefined,next.body)
    res.writeHead(next.code,{'content-type':'application/json'})
    res.end(next.reply===null?'':JSON.stringify(next.reply))
  }catch(e){
    error??=e
    res.writeHead(400).end('{}')
  }
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin='http://127.0.0.1:'+server.address().port
const script=join(import.meta.dirname,'check-account-preview.ps1')
const desktop=spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',script,origin,
  ...(process.argv[2]?[resolve(process.argv[2])]:[])],{windowsHide:true,stdio:['pipe','pipe','inherit'],timeout:35000})
const closed=once(desktop,'close')
const reader=createInterface({input:desktop.stdout})[Symbol.asyncIterator]()
const expect=(method,path,body,reply,code=200)=>plan.push({method,path,body,reply,code})
async function step(input){
  if(input)desktop.stdin.write((typeof input==='string'?input:JSON.stringify(input))+'\n')
  const {done,value}=await reader.next()
  if(error)throw error
  assert.ok(!done,'desktop closed before test completion')
  assert.equal(plan.length,0,'expected request did not arrive')
  return JSON.parse(value)
}
async function login(reconnect=false){
  const grant={user_code:'DEADBEEF00',device_code:'x'.repeat(43),expires_in:120,interval:5}
  const claim={grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:grant.device_code}
  expect('POST','/connect/device',{client_name:'可可龙本地版',purpose:'local-retention'},grant)
  expect('POST','/connect/token',claim,{error:'authorization_pending'},400)
  assert.equal((await step(reconnect?'reconnect':null)).url,origin+'/connect?code='+grant.user_code)
  expect('POST','/connect/token',claim,{access_token:token,scope})
  expect('GET',api,undefined,quota(2))
  assert.deepEqual(await step('approved'),{remaining:2})
}
const stopped=remaining=>({unavailable:true,remaining})
const input=()=>({body:'以后写周报，先列三条结论。',id:randomUUID()})
function reserveOnly(job,extra={},code=200){
  expect('POST',reserve,{requestId:job.id},{scope,requestId:job.id,proof,validForMs:15000,...extra},code)
}
try{
  await login()
  // A false positive allowance, malformed proof or expired session must never
  // turn a balance check into a request with the user's message attached.
  for(const invalid of [{remaining:4},{remaining:'1'},{remaining:0,retryAfterMs:0},{scope:'other'}]){
    expect('GET',api,undefined,{...quota(1),...invalid})
    const status=await step('status')
    assert.equal(status.ok,false)
    assert.match(status.summary,/核实/)
    assert.deepEqual(await step(input()),stopped(0))
  }
  expect('GET',api,undefined,quota(2))
  assert.equal((await step('status')).remaining,2)
  for(const invalid of [{proof:'*'.repeat(43)},{requestId:randomUUID()},{validForMs:1},{validForMs:'15000'}]){
    const job=input()
    reserveOnly(job,invalid)
    assert.deepEqual(await step(job),stopped(2))
  }
  const lost=input()
  expect('POST',reserve,{requestId:lost.id},{...quota(0),code:'quota_exhausted'},429)
  assert.deepEqual(await step(lost),stopped(0))
  assert.deepEqual(await step(input()),stopped(0))
  expect('GET',api,undefined,quota(1))
  const refreshed=await step('status')
  assert.equal(refreshed.ok,true)
  assert.match(refreshed.summary,/可用 1 次/)
  // Refresh does not submit or replay either blocked message.
  const fresh=input()
  reserveOnly(fresh)
  expect('POST',api,{text:fresh.body,requestId:fresh.id,proof},{},503)
  assert.deepEqual(await step(fresh),stopped(1))
  expect('GET',api,undefined,null,401)
  const denied=await step('status')
  assert.equal(denied.connected,false)
  assert.match(denied.summary,/重新连接/)
  assert.deepEqual(await step(input()),stopped(0))
  await login(true)
  expect('DELETE',api,{}, {revoked:true})
  assert.deepEqual(await step('disconnect'),{disconnected:true})
  assert.equal((await closed)[0],0)
  console.log('PASS Windows DEV: allowance validation, reservation refusal, refresh, no replay, provider failure, revocation, reconnect')
}finally{
  desktop.stdin.end()
  server.closeAllConnections()
  server.close()
}
