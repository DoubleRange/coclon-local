import {join} from 'node:path'
import {localWorker} from './ranking.mjs'
import {contextModel} from './context-model.mjs'

// No raw entries, stored prompts or model credentials. Only per-request labels
// selected by the permission checks in library.mjs can reach either worker.
export function localTaskResolver(root, {
  vectors=contextModel(join(root,'ContextModel')),
  rerank=localWorker(join(root,'Ranker')),
  timeout=4500
}={}){
  let generation=0
  function stop(){generation++;vectors.stop();rerank.stop()}
  async function choose(query,pool,run){
    const options=[...pool].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]))
      .slice(0,64).map(([name])=>name)
    if(!options.length)return null
    if(rerank.available)rerank.warm?.()
    const scores=vectors.available?await vectors.score(query,options):null
    if(run!==generation)return null
    let ranked=options.map((name,i)=>({name,cos:scores?.[i]??0,overlap:pool.get(name)}))
    if(scores)ranked.sort((a,b)=>b.cos-a.cos)
    if(rerank.available){
      ranked=ranked.slice(0,12)
      const values=await rerank.score(ranked.map(x=>[query,x.name]))
      // GTE logits and cosine similarities have different scales. Reject
      // weak matches and nearly tied alternatives instead of guessing.
      // Bound the cross-encoder's influence; a high logit for a shared verb
      // must not dominate a better match for the entire phrase.
      ranked=ranked.map((row,i)=>({...row,logit:values[i],
        value:scores?row.cos+0.45*Math.tanh(values[i]):values[i]}))
        .sort((a,b)=>b.value-a.value)
      const [best,next]=ranked
      if(run!==generation || !Number.isFinite(best.value) || (next && best.value-next.value<(scores?0.09:0.14)))return null
      if(scores){
        if(best.value<0.62 || best.cos<0.45 || best.logit< -0.45)return null
      }else if(best.logit<(best.overlap?0.10:0.40))return null
      return best.name
    }
    const [best,next]=ranked
    if(!scores || best.cos<0.78 || (next && best.cos-next.cos<0.09))return null
    return best.name
  }
  return {stop,get available(){return vectors.available || rerank.available},
    async resolve(query,pool){
      let timer
      try {
        return await Promise.race([choose(query,pool,generation),new Promise(done=>{
          timer=setTimeout(()=>{stop();done(null)},timeout)
        })])
      } catch {return null}
      finally {clearTimeout(timer)}
    }}
}
