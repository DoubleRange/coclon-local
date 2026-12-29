// Only loaded by the isolated DSH CLI in check-context-clients.py.
// Read the CLI's actual declarations and user turn. No direct access to COCLON.
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
const resolve=createRequire(process.argv[1]).resolve
const {LlmAdapter}=await import(pathToFileURL(resolve('@deepseek-ai/dsh-llm')))
export const name='coclon-context-qa'
export const inject=['llm']

class LocalModel extends LlmAdapter {
  async resolveModel(provider,model){return {provider,id:model,name:model}}
  async *stream({messages,tools=[]}){
    const index=0
    const reply=messages.findLast(m=>m.role==='tool')
    if(!reply){
      const available=tools.map(t=>t.name)
      const matches=available.filter(t=>t.endsWith('__coclon_recall'))
      if(matches.length!==1 || available.some(t=>t.endsWith('__coclon_propose')))
        throw new Error('Expected one read-only connection')
      const input=messages.filter(m=>m.role==='user')
      const query=process.env.COCLON_TEST_QUERY
      if(!query || !JSON.stringify(input).includes(query))throw new Error('Missing current task')
      const id='qa-read-context',name=matches[0],args=JSON.stringify({query})
      yield {type:'block-start',index,blockType:'tool-call'}
      yield {type:'tool-call-delta',index,id,name,argumentsDelta:args}
      yield {type:'block-end',index,block:{type:'tool-call',id,name,arguments:args}}
      yield {type:'finish',reason:{kind:'tool-calls'}}
      return
    }
    const text='QA_CONTEXT '+reply.content.filter(b=>b.type==='text').map(b=>b.text).join('')
    yield {type:'block-start',index,blockType:'text'}
    yield {type:'text-delta',index,text}
    yield {type:'block-end',index,block:{type:'text',text}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
}

export function apply(ctx){
  ctx.llm.registerAdapter(['coclon-qa'],new LocalModel())
}
