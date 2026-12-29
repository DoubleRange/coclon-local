// Shared one-click test for the two CLI loopback fixtures. The caller starts
// the real CLI for each turn with an isolated profile and a scripted model.
import assert from 'node:assert/strict'

export async function checkContextReader(owner,client,turn){
  const args={ids:[client],confirm:true}
  assert.equal((await owner('enableContext',args)).results[0]?.status,'installed')
  assert.equal((await owner('enableContext',args)).results[0]?.status,'existing')
  const state=await owner('state')
  assert.equal(state.links.length,1)
  const [link]=state.links
  assert.ok(link.automatic && link.installed && link.canRead && !link.canPropose && !link.discovery)
  const name='coclon_'+link.id.slice(0,8)
  const evidence='private-only-test-marker',query='帮我检索文献'
  const entry={projectId:state.settings.lastProject,title:'选材范围',scenes:['文献检索'],
    kind:'judgment',subtype:'preference',except:'理论综述',evidence}
  await owner('save',{...entry,scope:'private',body:evidence})
  const allowed=await owner('save',{...entry,scope:'agents',body:'只看近三年的顶刊。'})
  const current=await owner('save',{scope:'agents',id:allowed.id,revision:allowed.revision,body:'改为近五年，附中文摘要。'})
  const result=await turn(query,name)
  assert.ok(!JSON.stringify(result).includes(evidence))
  assert.deepEqual(result.map(r=>[r.body,r.except]),[[current.body,entry.except]])
  console.log('PASS',client,'one-click read-only context returns the approved revision without private material')
  await owner('decide',{id:current.id,revision:current.revision,action:'archive'})
  assert.deepEqual(await turn(query,name),[])
  assert.equal((await owner('list',{status:'pending'})).count,0)
  assert.ok(!(await owner('state')).links[0].lastHook)
  await owner('detachClient',{id:link.id,confirm:true})
  await owner('revoke',{id:link.id})
  assert.equal((await owner('state')).links.length,0)
  console.log('PASS',client,'withdrawn context unavailable, no submissions or reminder hook')
}
