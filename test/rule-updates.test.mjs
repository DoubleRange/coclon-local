import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLibrary} from '../lib/library.mjs'

const keep={model:'decision-model',answers:{retain:{
  type:'choice',choice:'keep',confidence:0.94,probabilities:{keep:0.97,skip:0.02,uncertain:0.01}
}}}
const scene='论文检索'
const meta={title:'文献发表年份',subtype:'preference',scenes:[scene]}
const original='以后检索论文只看近五年，此外，经典理论文章不受年份限制。'
const correction='我改主意了，以后检索论文不再限制年份。'
function setup(t){
  const cwd=mkdtempSync(join(tmpdir(),'coclon-rule-'))
  const lib=createLibrary(cwd), owner=lib.owner
  t.after(()=>{lib.close();rmSync(cwd,{recursive:true,force:true,maxRetries:3})})
  const since=Date.now()-1
  const link=owner('connect',{name:'Codex',automatic:true,canPropose:true,allWorkspaces:true,client:'codex'})
  owner('rememberSetup',{id:link.id,client:'codex',localSession:true,eventsOnly:true})
  owner('judgeMode',{since})
  const detail=({id})=>owner('detail',{id})
  const propose=(prompt,result=meta)=>{
    lib.captureLocal(link.id,{session_id:'test',hook_event_name:'UserPromptSubmit',cwd,prompt})
    const first=owner('decisionInput',{since})
    assert.equal(first.body,prompt)
    const second=owner('decisionResult',{id:first.id,result:keep})
    assert.deepEqual(Object.keys(second).sort(),['body','id','names'])
    const pending=owner('finishOrganization',{id:first.id,result})
    assert.ok(pending.id)
    return detail(pending)
  }
  const decide=(value,action='approve',scope='private')=>owner('decide',{id:value.id,revision:value.revision,action,scope})
  const projectId=owner('state').projects[0].id
  const save=(body,extra={})=>owner('save',{...meta,body,kind:'judgment',projectId,scope:'private',...extra})
  return {owner,lib,link,propose,detail,decide,projectId,save}
}

test('a changed exception is not deduplicated; an explicit correction is reviewed with both quotes and undo restores the earlier rule',t=>{
  const {propose,detail,decide,owner}=setup(t)
  const first=decide(propose(original))
  const second=propose('以后检索论文只看近五年，此外，经典理论文章也不能破例。')
  assert.notEqual(second.id,first.id)
  assert.equal(second.status,'pending')
  assert.equal(second.targetId,first.id)
  decide(second,'reject')
  const update=propose(correction)
  assert.equal(update.targetId,first.id)
  assert.equal(update.targetRevision,first.revision)
  assert.equal(update.ruleRevision,true)
  assert.equal(update.previousQuote,original)
  assert.equal(update.evidence,correction)
  assert.equal(detail(first).body,original)
  assert.equal(owner('tick',{allowAlert:true}).alert.canSave,false)
  const merged=decide(update)
  assert.equal(merged.id,first.id)
  assert.equal(merged.body,correction)
  assert.equal(owner('list',{scene,status:'active'}).count,1)
  assert.equal(owner('version',{id:first.id,revision:first.revision}).evidence,original)
  const back=decide(merged,'undo')
  assert.equal(back.body,original)
  assert.equal(back.evidence,original)
  assert.equal(detail(update).status,'pending')
  assert.equal(detail(update).stale,false)
  assert.equal(owner('list',{scene,status:'active'}).count,1)
})

test('a supplement preserves effective text, conditions and recipients, with no model control over the target',t=>{
  const {propose,decide,owner,save,lib}=setup(t)
  const connect=name=>owner('connect',{name,automatic:true,canRead:true})
  const first=connect('Reader A')
  const prior=save('检索论文只看近五年。',{group:'文献',when:'初筛',except:'综述',scope:'agents',evidence:'本人的私人备注'})
  const other=connect('Reader B')
  const quote='再加一条例外，经典论文不受年份限制。'
  const next=propose(quote,{...meta,operation:'extend',targetId:'other',scope:'project',body:'不可信的改写'})
  assert.equal(next.targetId,prior.id)
  assert.equal(next.previousQuote,undefined)
  assert.equal(next.body,prior.body+'\n'+quote)
  assert.equal(next.evidence,quote)
  assert.equal(next.scope,'private')
  const accepted=decide(next,'approve','agents')
  assert.deepEqual(accepted.readers,[first.id])
  assert.deepEqual([accepted.group,accepted.when,accepted.except],['文献','初筛','综述'])
  const task={query:'经典论文',scene}
  assert.equal(lib.bind(first.token).recall(task)[0].body,accepted.body)
  assert.deepEqual(lib.bind(other.token).recall(task),[])
})

test('same scene alone, ambiguous candidates, a different project and untrusted agent proposals cannot select a private record',t=>{
  const {propose,save,owner,lib,link}=setup(t)
  const prev=save(original)
  assert.equal(propose('我改主意了，以后检索论文不再要求翻译摘要。',{...meta,operation:'replace',targetId:prev.id}).targetId,undefined)
  assert.equal(propose('请记住，我改主意了，以后检索论文不再限制年份。',{...meta,scenes:['会议文献']}).targetId,undefined)
  assert.equal(propose('我改主意了，以后检索论文不再限制年份，只附英文摘要。',{...meta,project:'会议'}).targetId,prev.id)
  owner('project',{name:'会议'})
  assert.equal(propose('会议项目里，我改主意了，以后检索论文不再限制年份。',{...meta,project:'会议'}).targetId,undefined)
  save('发表年份限制改为近三年。')
  assert.equal(propose(correction).targetId,undefined)
  const agent=lib.bind(link.token)
  assert.throws(()=>agent.propose({...meta,kind:'judgment',body:correction,targetId:prev.id,targetRevision:prev.revision}),{statusCode:409})
  assert.throws(()=>agent.propose({...meta,kind:'judgment',body:correction,operation:'replace'}))
})

test('a stale proposal cannot overwrite a manual edit even when the model requested replacement',t=>{
  const {propose,decide,save,detail}=setup(t)
  const prev=save(original)
  const draft=propose(correction,{...meta,operation:'replace'})
  const current=save('只看近十年的文献。',{id:prev.id,revision:prev.revision})
  assert.equal(detail(draft).stale,true)
  assert.throws(()=>decide(draft),{statusCode:409})
  assert.equal(detail(prev).body,current.body)
})

test('the verb in a scene name is not a request to update the current rule',t=>{
  const {propose,decide}=setup(t)
  const topic={title:'补充实验的回复顺序',subtype:'preference',scenes:['审稿回复中的补充实验']}
  decide(propose('我希望审稿意见涉及补充实验时，先写结论再附表格。',topic))
  const next=propose('我喜欢审稿回复中的补充实验先介绍结论，再写其他内容。',topic)
  assert.equal(next.targetId,undefined)
})

test('an explicit exception with negation extends the rule even when the provider suggests replacing it',t=>{
  const {propose,save}=setup(t)
  const prior=save('检索论文只看近五年。')
  const quote='补充一点，经典论文不再限制年份。'
  const next=propose(quote,{...meta,operation:'replace'})
  assert.equal(next.targetId,prior.id)
  assert.equal(next.body,prior.body+'\n'+quote)
})

test('explicitly repeating a superseded rule starts a new review instead of silently deduplicating it',t=>{
  const {propose,decide,detail}=setup(t)
  const first='请记住以后检索论文只看近五年。'
  const prior=decide(propose(first))
  const changed=decide(propose(correction))
  assert.equal(changed.id,prior.id)
  const again=propose(first)
  assert.equal(again.status,'pending')
  assert.equal(again.targetId,prior.id)
  assert.equal(detail(prior).body,correction)
  assert.equal(again.previousQuote,correction)
})

test('an explicit new request can re-propose an ignored quote without restoring the archived record',t=>{
  const {propose,decide,detail,owner}=setup(t)
  const message='请记住我叫小橙。'
  const first=propose(message,{title:'姓名',subtype:'profile',scenes:[]})
  decide(first,'reject')
  const next=propose(message,{title:'姓名',subtype:'profile',scenes:[]})
  assert.notEqual(next.id,first.id)
  assert.equal(detail(first).status,'archived')
  assert.equal(next.scope,'private')
  assert.equal(next.status,'pending')
  assert.equal(owner('list',{status:'active'}).count,0)
  assert.equal(owner('list',{status:'pending'}).count,1)
  assert.equal(propose(message,{title:'个人姓名',subtype:'profile',scenes:[]}).id,next.id)
  const vague=propose('我习惯检索论文时参考发表年份。')
  decide(vague,'reject')
  assert.equal(propose('我习惯检索论文时参考发表年份。').status,'archived')
})
