import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const bin = fileURLToPath(new URL('../bin/mcp.mjs', import.meta.url))
const protocolVersion = '2025-06-18'

// The local server replies in request order, one JSON object per line.
// Keep the wire-level session available for protocol tests.
export function startSession({ home,projectId,agent }) {
  if (![home,projectId,agent].every(value => typeof value === 'string' && value.trim())) {
    throw new Error('请指定资料目录、项目和 Agent 名称')
  }
  const child = spawn(process.execPath, [bin,'--home',resolve(home),'--project',projectId,'--agent',agent], {
    cwd:home, windowsHide:true, env:{},
  })
  const lines = createInterface({ input:child.stdout })[Symbol.asyncIterator]()
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096) })
  const closed = new Promise(done => {
    child.once('error', () => done(null))
    child.once('close', done)
  })
  child.stdin.on('error', () => child.kill())
  let seq = 0

  function send(data) {
    if (!child.stdin.writable) throw new Error('本地 MCP 连接已关闭')
    child.stdin.write((typeof data === 'string' ? data : JSON.stringify(data)) + '\n')
  }
  async function receive(id) {
    const timer = setTimeout(() => child.kill(), 15000).unref()
    try {
      const { value,done } = await lines.next()
      if (done) throw new Error('本地 MCP 未响应，请核对资料目录和项目 ID')
      const reply = JSON.parse(value)
      if (reply.jsonrpc !== '2.0' || reply.id !== id) throw new Error('本地 MCP 响应与请求不匹配')
      return reply
    } finally {
      clearTimeout(timer)
    }
  }
  function request(method, params = {}) {
    const id = ++seq
    send({ jsonrpc:'2.0',id,method,params })
    return receive(id)
  }
  async function initialize() {
    const { result } = await request('initialize', {
      protocolVersion, capabilities:{}, clientInfo:{ name:'coclon-local-client', version:'0.1.0' },
    })
    if (result?.protocolVersion !== protocolVersion || !result.capabilities?.tools) {
      throw new Error('本地 MCP 协议或工具版本不匹配')
    }
    send({ jsonrpc:'2.0', method:'notifications/initialized' })
  }
  async function call(name, args = {}) {
    const { result,error } = await request('tools/call', { name,arguments:args })
    if (error) throw Object.assign(new Error(error.message), { code:error.code })
    const content = result?.content?.[0]
    if (content?.type !== 'text') throw new Error('本地工具返回的内容格式不正确')
    if (result.isError) throw Object.assign(new Error(content.text), { code:'MCP_TOOL_ERROR' })
    return JSON.parse(content.text)
  }
  async function close() {
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 3000).unref()
    const code = await closed
    clearTimeout(timer)
    if (code !== 0) throw new Error('本地 MCP 进程异常退出')
    return stderr
  }
  return { send,receive,request,initialize,call,close }
}

export async function openClient(options) {
  const session = startSession(options)
  try {
    await session.initialize()
    return { call:session.call, close:session.close }
  } catch (error) {
    await session.close().catch(() => {})
    throw error
  }
}
