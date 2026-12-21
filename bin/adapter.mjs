#!/usr/bin/env node
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { serveAgent } from '../lib/stdio.mjs'

const [mode,home,key] = process.argv.slice(2)
const connection = process.env.COCLON_CONNECTION_TOKEN || process.env.COCLON_CONNECTION
let reply='{}'
async function hook() {
  let length = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 512 * 1024) return
    chunks.push(chunk)
  }
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  let event = JSON.parse(raw)
  if(event?.hook_event_name==='beforeSubmitPrompt'||event?.hook_event_name==='stop'){
    const submit=event.hook_event_name==='beforeSubmitPrompt'
    if(submit)reply='{"continue":true}'
    // Multi-root input requires a global grant. Never treat the first root
    // as the owner of this message or mix it into single-folder history.
    if(!Array.isArray(event.workspace_roots)||!event.workspace_roots.length||event.workspace_roots.length>32)return
    event={hook_event_name:submit?'UserPromptSubmit':'Stop',
      ...(event.workspace_roots.length>1?{cursorRoots:event.workspace_roots}:{}),
      cwd:event.workspace_roots[0],session_id:event.conversation_id||event.session_id,
      prompt:submit?event.prompt:undefined}
  }
  if (!['UserPromptSubmit','Stop'].includes(event?.hook_event_name)) return
  const lib = createLibrary(home)
  try { lib.capture(key,event) } finally { lib.close() }
}
try {
  if (!statSync(join(home,'library.sqlite')).isFile()) throw new Error()
  if (mode==='hook') await hook()
  else if (mode==='mcp' && connection && !key) {
    const lib = createLibrary(home)
    try { await serveAgent(lib.bind(connection)) }
    finally { lib.close() }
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
