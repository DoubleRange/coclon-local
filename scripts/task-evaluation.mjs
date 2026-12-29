import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLibrary} from '../lib/library.mjs'

// Evaluate the second Agent's tool result, not a fabricated final answer.
// Keep all 12 topics in the same library so spurious results remain visible.
export function taskPairs(pairs){
  const home=mkdtempSync(join(tmpdir(),'coclon-pairs-'))
  const lib=createLibrary(home), {owner}=lib
  try{
    const source=lib.bind(owner('connect',{name:'A',canPropose:true}).token)
    const grant=owner('connect',{name:'B',canRead:true})
    const reader=lib.bind(grant.token)
    const access=query=>reader.recall({query})
    const proposals=pairs.map(([scene,body])=>source.propose({title:scene,kind:'judgment',
      subtype:'preference',scenes:[scene],body,evidence:'private-test-source'}))
    for(const [scene] of pairs)assert.deepEqual(access(scene),[],'pending data visible')
    const saved=proposals.map(({id,revision})=>owner('decide',{id,revision,action:'approve',scope:'agents'}))
    const outsider=lib.bind(owner('connect',{name:'C',canRead:true}).token)
    const details=pairs.map(([scene,body,replacement,task,control],i)=>{
      const {id,revision}=saved[i]
      assert.deepEqual(outsider.recall({query:scene}),[],'a new connection inherited access')
      const before=access(task),negative=access(control)
      assert.ok(!JSON.stringify([before,negative]).includes('private-test-source'))
      const edited=owner('save',{id,revision,scope:'agents',body:replacement})
      const updated=access(task)
      assert.ok(!updated.some(r=>r.id===id && r.body!==replacement),'stale revision returned')
      owner('decide',{id,revision:edited.revision,action:'undo'})
      const restored=access(task)
      assert.ok(!restored.some(r=>r.id===id && r.body!==body),'undo returned stale data')
      return {scene,task,control,first:before[0]?.id===id && before[0].body===body,
        other:before.filter(r=>r.id!==id).length,unrelated:negative.length>0,
        corrected:updated[0]?.id===id && updated[0].body===replacement,
        restored:restored[0]?.id===id && restored[0].body===body}
    })
    owner('revoke',{id:grant.id})
    assert.throws(()=>access(pairs[0][0]),{statusCode:403})
    const count=key=>details.filter(d=>d[key]).length
    return {tasks:pairs.length,first:count('first'),unrelated:count('unrelated'),
      extraResults:count('other'),corrected:count('corrected'),restored:count('restored'),details}
  }finally{
    lib.close()
    rmSync(home,{recursive:true,force:true,maxRetries:4})
  }
}
