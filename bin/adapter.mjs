#!/usr/bin/env node
import { statSync } from 'node:fs'
import { join,dirname } from 'node:path'
import { spawn } from 'node:child_process'

const [mode,home,key] = process.argv.slice(2)
const connection = process.env.COCLON_CONNECTION_TOKEN || process.env.COCLON_CONNECTION
let reply='{}'
// Cursor waits for beforeSubmitPrompt. Hand the minimal event to a hidden
// process via stdin, so a locked database cannot hold up the conversation.
function relay(event){
  if(!/^[a-f0-9]{64}$/.test(key) || typeof event.session_id!=='string' ||
     (event.hook_event_name==='UserPromptSubmit' && typeof event.prompt!=='string'))return
  const child=spawn(process.execPath,['--disable-warning=ExperimentalWarning',process.argv[1],'hook',home,key],{
    windowsHide:true,detached:true,cwd:dirname(process.execPath),
    env:{SystemRoot:process.env.SystemRoot},stdio:['pipe','ignore','ignore']
  })
  child.once('error',()=>{})
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(event))
  child.unref()
}
async function hook() {
  // Timestamp before stdin/database waits. Preserve earlier times from
  // queued plugins or the Cursor relay so a pause cannot be replayed.
  const received=Date.now()
  let length = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 512 * 1024) return
    chunks.push(chunk)
  }
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  let event = JSON.parse(raw)
  const observedAt=Number.isSafeInteger(event?.observedAt)?Math.min(received,event.observedAt):received
  if(event?.hook_event_name==='beforeSubmitPrompt'||event?.hook_event_name==='stop'){
    const submit=event.hook_event_name==='beforeSubmitPrompt'
    if(submit)reply='{"continue":true}'
    // Multi-root input requires a global grant. Never treat the first root
    // as the owner of this message or mix it into single-folder history.
    if(!Array.isArray(event.workspace_roots)||!event.workspace_roots.length||event.workspace_roots.length>32)return
    event={hook_event_name:submit?'UserPromptSubmit':'Stop',observedAt,
      ...(event.workspace_roots.length>1?{cursorRoots:event.workspace_roots}:{}),
      cwd:event.workspace_roots[0],session_id:event.conversation_id||event.session_id,
      prompt:submit?event.prompt:undefined,last_assistant_message:submit?undefined:event.last_assistant_message}
    return relay(event)
  }
  if (!['UserPromptSubmit','Stop'].includes(event?.hook_event_name)) return
  event.observedAt=observedAt
  if (!statSync(join(home,'library.sqlite')).isFile()) return
  const {createLibrary}=await import('../lib/library.mjs')
  const lib = createLibrary(home)
  let recent
  try { lib.capture(key,event,info=>{recent=info}) } finally { lib.close() }
  if(recent){
    const {forwardRecent}=await import('../lib/recent.mjs')
    forwardRecent(recent,event)
  }
}
try {
  if (mode==='hook') await hook()
  else if (mode==='mcp' && connection && !key) {
    if (!statSync(join(home,'library.sqlite')).isFile()) throw new Error()
    const {createLibrary}=await import('../lib/library.mjs')
    const {serveAgent}=await import('../lib/stdio.mjs')
    const {localTaskResolver}=await import('../lib/context-resolver.mjs')
    const lib = createLibrary(home)
    const resolver=localTaskResolver(dirname(home))
    try { await serveAgent(lib.bind(connection,resolver)) }
    finally { resolver.stop();lib.close() }
  } else throw new Error()
} catch {
  if (mode!=='hook') {
    console.error('无法连接可可龙。请检查本地资料与连接授权。')
    process.exitCode = 1
  }
} finally {
  // Hook failures must never block the user's actual task or echo input.
  if (mode==='hook') process.stdout.write(reply+'\n')
}
