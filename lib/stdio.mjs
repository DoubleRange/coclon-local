import { once } from 'node:events'
import { createSession, rpcError } from './mcp.mjs'

// Bound buffering before decoding JSON, discarding oversized lines through LF.
async function* lines(stream) {
  const buffer = Buffer.alloc(8 * 1024 * 1024)
  let size = 0
  const frame = () => size > buffer.length ? null : buffer.subarray(0,size)
  for await (const chunk of stream) {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf(10,start)
      const end = newline < 0 ? chunk.length : newline
      const next = size + end - start
      if (next <= buffer.length) chunk.copy(buffer,size,start,end)
      size = next
      if (newline < 0) break
      if (size) yield frame()
      size = 0
      start = newline + 1
    }
  }
  if (size) yield frame()
}

const decoder = new TextDecoder('utf-8', { fatal:true })
function receive(line, dispatch) {
  if (!line) return rpcError(null, -32600, '请求超过 8 MiB')
  let request
  try {
    const text = decoder.decode(line)
    if (!text.trim()) return
    request = JSON.parse(text)
  } catch {
    return rpcError(null, -32700, '请发送有效的 UTF-8 JSON')
  }
  return dispatch(request)
}

export async function serveAgent(agent) {
  const dispatch = createSession(agent)
  const { stdin,stdout } = process
  stdout.on('error', () => stdin.destroy())
  for await (const line of lines(stdin)) {
    const response = await receive(line, dispatch)
    if (response && !stdout.write(JSON.stringify(response) + '\n')) await once(stdout,'drain')
  }
}
