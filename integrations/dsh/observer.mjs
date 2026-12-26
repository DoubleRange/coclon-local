// A native Cordis bridge and a local stdio launcher. No dependencies on the
// host's package resolution or any transcript. The same entry runs under the
// host Node for events and COCLON's bundled Node for the MCP transport.
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const name = 'coclon-events'
export const inject = ['agents', 'workingDirectory']
const adapter = fileURLToPath(new URL('../../bin/adapter.mjs', import.meta.url))

function credentials(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const {token, home} = credentials(process.argv[3])
    if (process.argv[2] !== 'mcp' || !/^[a-f0-9]{64}$/.test(token) || !isAbsolute(home)) throw new Error()
    process.env.COCLON_CONNECTION = token
    process.argv = [process.execPath, adapter, 'mcp', home]
    await import('../../bin/adapter.mjs')
  } catch {
    console.error('无法连接可可龙，请重新检查连接授权。')
    process.exitCode = 1
  }
}

function forward(command, grant, payload) {
  return new Promise(resolve => {
    const args = ['--disable-warning=ExperimentalWarning', adapter, 'hook', grant.home, grant.hookToken]
    const child = spawn(command, args, {
      windowsHide: true, timeout: 3000, env: {SystemRoot: process.env.SystemRoot},
      stdio: ['pipe', 'ignore', 'ignore'],
    })
    child.stdin.on('error', () => {})
    child.once('error', resolve)
    child.once('close', resolve)
    child.stdin.end(JSON.stringify(payload))
  })
}

export function apply(ctx, {command, key}) {
  const sent = new WeakMap()
  let queued=0, tail=Promise.resolve()
  function enqueue(grant,payload) {
    if (queued>=16) return false
    queued++
    tail=tail.then(()=>forward(command,grant,payload)).catch(()=>{}).finally(()=>{queued--})
    return true
  }
  function observe({agent, messages}) {
    const observedAt = Date.now()
    const {session} = agent
    if (!messages.length || ctx.workingDirectory.host?.(session)) return
    const cwd = ctx.workingDirectory.get(session)
    const grant = credentials(key)
    if (!isAbsolute(cwd) || /^[\\/]{2}/.test(cwd) || !/^[a-f0-9]{64}$/.test(grant.hookToken)) return
    if (grant.allWorkspaces !== true) {
      if (!isAbsolute(grant.folder)) return
      const path = relative(realpathSync.native(grant.folder), realpathSync.native(cwd))
      if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) return
    }
    const scope = {cwd, session_id: session.header.id}
    // Ignore assistant output, tool results, synthetic context and attachments.
    for (const message of messages) {
      if (message.role !== 'user' || message.source?.kind !== 'user' || message.content?.length !== 1) continue
      const block = message.content[0]
      if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length > 1400) continue
      if(enqueue(grant, {...scope, observedAt, hook_event_name: 'UserPromptSubmit', prompt: block.text}))sent.set(agent, scope)
    }
  }
  ctx.on('agent/pre-step', (payload, next) => {
    try { observe(payload) }
    catch { /* Missing or revoked connectors never interrupt the host. */ }
    return next()
  })
  ctx.on('agent/turn-stopping', ({agent}) => {
    const observedAt = Date.now()
    const scope = sent.get(agent)
    if (!scope) return
    sent.delete(agent)
    try { enqueue(credentials(key), {...scope, observedAt, hook_event_name: 'Stop'}) }
    catch { /* No logging of private input or paths. */ }
  })
}
