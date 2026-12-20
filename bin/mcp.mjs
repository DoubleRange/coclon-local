#!/usr/bin/env node
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { createStore } from '../lib/store.mjs'
import { serveAgent } from '../lib/stdio.mjs'

const usage = 'node bin/mcp.mjs --home <已有资料目录> --project <项目 ID> --agent <名称>'
function binding(args) {
  const options = new Map()
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i+1]
    if (!['--home','--project','--agent'].includes(key) || options.has(key) ||
      !value?.trim() || value.startsWith('--')) throw new Error(usage)
    options.set(key, value)
  }
  const home = options.get('--home'), projectId = options.get('--project'), agent = options.get('--agent')
  if (!home || !projectId || !agent || projectId === 'global' ||
    !statSync(join(home,'store.sqlite')).isFile()) throw new Error(usage)
  return { home,projectId,agent }
}

async function serve(args) {
  const { home,projectId,agent } = binding(args)
  const db = createStore(home)
  try {
    await serveAgent(db.bindAgent({ projectId,agent }))
  } finally {
    db.close()
  }
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--help') {
  console.error(usage)
} else {
  try {
    await serve(args)
  } catch {
    console.error('COCLON Local 连接失败，请检查本地资料目录、项目和 Agent 名称。\n' + usage)
    process.exitCode = 1
  }
}
