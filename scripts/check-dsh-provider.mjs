// Deterministic, offline model for check-dsh.mjs. It asks the real Harness
// tool runtime for an MCP read and returns exactly the resulting text.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
const resolve = createRequire(process.argv[1]).resolve
const { LlmAdapter } = await import(pathToFileURL(resolve('@deepseek-ai/dsh-llm')))
export const inject = ['llm']
export const name = 'coclon-qa-provider'

class TestModel extends LlmAdapter {
  async resolveModel(provider, model) {
    return {provider, id: model, name: model}
  }
  async *stream({ messages }) {
    const result = messages.findLast(message => message.role === 'tool')
    const index = 0
    if (!result) {
      const id = 'qa-lookup'
      const name = process.env.COCLON_TEST_TOOL
      const args = JSON.stringify({query:'短片现场声'})
      yield {type:'block-start', index, blockType:'tool-call'}
      yield {type:'tool-call-delta', index, id, name, argumentsDelta:args}
      yield {type:'block-end', index, block:{type:'tool-call', id, name, arguments:args}}
      yield {type:'finish', reason:{kind:'tool-calls'}}
      return
    }
    const text = 'MCP RESULT ' + result.content.filter(b => b.type === 'text').map(b => b.text).join('')
    yield {type:'block-start', index, blockType:'text'}
    yield {type:'text-delta', index, text}
    yield {type:'block-end', index, block:{type:'text', text}}
    yield {type:'finish', reason:{kind:'stop'}}
  }
}

export function apply(ctx) {
  ctx.llm.registerAdapter(['coclon-qa'], new TestModel())
}
