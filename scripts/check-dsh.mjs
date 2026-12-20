// node scripts/check-dsh.mjs <Node 24 executable> <@deepseek-ai/dsh/lib/bin.js>
// No credentials, real profile, paid API, or network model. Requires dsh 0.3.0-rc.4.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { setTimeout } from 'node:timers/promises'

const runtime = resolve(process.argv[2])
const cli = resolve(process.argv[3])
const temp = mkdtempSync(join(tmpdir(), 'CoclonDsh-'))
const work = join(temp, '剪辑 场景')
const home = join(temp, '临时资料库')
const root = join(home, 'test-dsh')
const provider = fileURLToPath(new URL('./check-dsh-provider.mjs', import.meta.url))
const system = process.env.SystemRoot
const env = {
  DSH_HOME:root, DSH_TELEMETRY_DISABLED:'1',
  HOME:temp, USERPROFILE:temp, APPDATA:temp, LOCALAPPDATA:temp, TMP:temp, TEMP:temp,
  USERNAME:'COCLON-QA', NO_COLOR:'1', HTTP_PROXY:'http://127.0.0.1:9', HTTPS_PROXY:'http://127.0.0.1:9',
  PATH:[dirname(runtime),join(system,'System32'),join(system,'System32','WindowsPowerShell','v1.0')].join(';'),
  SystemRoot:system, WINDIR:system, PATHEXT:'.COM;.EXE;.BAT;.CMD', COMSPEC:join(system,'System32','cmd.exe'),
}
// Use the same process boundary and explicit write confirmation as the WPF client.
const bridge = fileURLToPath(new URL('../bin/desktop.mjs', import.meta.url))
const desktop = spawn(process.execPath, ['--disable-warning=ExperimentalWarning',bridge,home], {
  env:{...env,COCLON_ISOLATED:'1'},cwd:temp,windowsHide:true,stdio:['pipe','pipe','ignore'],
})
const lines = createInterface({input:desktop.stdout})[Symbol.asyncIterator]()
async function owner(op,args={}) {
  desktop.stdin.write(JSON.stringify({op,args})+'\n')
  const {value} = await lines.next()
  const reply = JSON.parse(value)
  assert.ok(reply.ok, 'Desktop operation failed: '+op)
  return reply.value
}
function run(args, cwd = work) {
  const result = spawnSync(runtime, [cli,...args], {env,cwd,timeout:30000,windowsHide:true,encoding:'utf8',maxBuffer:4*1024*1024})
  if(result.status !== 0) throw new Error('DSH run failed: ' + result.stderr.slice(-1200))
  return result.stdout
}

try {
  mkdirSync(work)
  console.log('DeepSeek Harness',run(['--version']).trim())
  const projectId = (await owner('state')).projects[0].id
  const config = await owner('connect',{client:'dsh',name:'DSH', projectId, folder:work, canRead:true, canPropose:true})
  assert.equal(config.root,root)
  await owner('installClient',{id:config.id,root,confirm:true})
  assert.equal((await owner('state')).links[0].installed,true)
  const operation = 'mcp__' + config.name + '__coclon_recall'
  env.COCLON_TEST_TOOL = operation
  const patch = join(temp, 'local-provider.yml')
  writeFileSync(patch, JSON.stringify([
    {id:'agent-default-model', config:{provider:'coclon-qa', model:'local'}},
    {insert:[{id:'coclon-qa', name:provider}]},
  ]))
  const base = ['headless', '--patch', patch]
  const dump = run([...base, '--dump-config'])
  assert.ok(dump.includes(config.name) && dump.includes('observer.mjs'))
  assert.ok(!dump.includes(JSON.parse(config.entry).env.COCLON_CONNECTION))
  console.log('PASS Cordis config loads MCP and observer without leaking tokens')
  const outside = join(temp, '未授权区域')
  mkdirSync(outside)
  run([...base,'以后剪短片我喜欢用低饱和的画面。'], outside)
  assert.ok(!(await owner('state')).links[0].lastHook)
  assert.equal((await owner('list',{status:'pending'})).count,0)
  console.log('PASS headless outside authorized project produced no event')
  const original = '以后剪辑短片时，我偏好自然的现场声。'
  const response = run([...base,original])
  assert.match(response,/MCP RESULT.*items/s)
  assert.ok(!response.includes('自然的现场声'))
  const link = (await owner('state')).links[0]
  assert.ok(link.lastSeen > 0 && link.lastHook > 0)
  const pending = await owner('list',{status:'pending'})
  assert.equal(pending.count,1)
  const item = await owner('detail',pending.items[0])
  assert.equal(item.body,original)
  await setTimeout(1350)
  assert.equal((await owner('tick',{allowAlert:true})).alert?.id,item.id)
  console.log('PASS real headless user message, turn stop, review alert and pending access denied')
  const edited = '短片转场保留现场声，人物对白除外。'
  const approved=await owner('decide',{id:item.id,revision:item.revision,action:'approve',scope:'project',changes:{body:edited}})
  const after = run([...base,'请查询短片的声音偏好。'])
  assert.ok(after.includes(edited) && !after.includes(original))
  assert.equal((await owner('list',{status:'pending'})).count,0)
  console.log('PASS headless MCP tool read after approval shows only edited text')
  await owner('decide',{id:item.id,revision:approved.revision,action:'undo'})
  const undone=run([...base,'请再查一次短片的声音偏好。'])
  assert.match(undone,/MCP RESULT.*items/s)
  assert.ok(!undone.includes(edited) && !undone.includes(original))
  console.log('PASS undo prevents future reads')
  await owner('detachClient',{id:config.id,confirm:true})
  await owner('revoke',{id:config.id})
  assert.equal((await owner('state')).links.length,0)
  assert.ok(!run([...base,'--dump-config']).includes(config.name))
  console.log('PASS detach and reload')
} finally {
  if (desktop.exitCode===null) {
    const stopped=once(desktop,'close')
    desktop.stdin.end()
    await stopped
  }
  assert.equal(dirname(realpathSync.native(temp)),realpathSync.native(tmpdir()))
  assert.match(basename(temp),/^CoclonDsh-\w{6}$/)
  await rm(temp,{recursive:true,force:true,maxRetries:8,retryDelay:200})
}
