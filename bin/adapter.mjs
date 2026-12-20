#!/usr/bin/env node
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { createLibrary } from '../lib/library.mjs'
import { serveAgent } from '../lib/stdio.mjs'

const [mode,home,key] = process.argv.slice(2)
async function hook() {
  let length = 0
  const chunks = []
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 512 * 1024) return
    chunks.push(chunk)
  }
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
  const event = JSON.parse(raw)
  if (!['UserPromptSubmit','Stop'].includes(event?.hook_event_name)) return
  const lib = createLibrary(home)
  try { lib.capture(key,event) } finally { lib.close() }
}
try {
  if (!statSync(join(home,'library.sqlite')).isFile()) throw new Error()
  if (mode==='hook') await hook()
  else if (mode==='mcp' && process.env.COCLON_CONNECTION && !key) {
    const lib = createLibrary(home)
    try { await serveAgent(lib.bind(process.env.COCLON_CONNECTION)) }
    finally { lib.close() }
  } else throw new Error()
} catch {
  if (mode!=='hook') {
    console.error('无法连接可可龙。请检查本地资料与连接授权。')
    process.exitCode = 1
  }
} finally {
  // Hook failures must never block the user's actual task or echo input.
  if (mode==='hook') process.stdout.write('{}\n')
}
