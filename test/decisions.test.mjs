import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createLibrary} from '../lib/library.mjs'
import {eligibleSnippet,retentionChoice} from '../lib/decisions.mjs'
import {interpret} from '../lib/semantic.mjs'

const name='经济学顶刊文献初筛'
const text='我希望检索经济学文献时，优先查看近期顶刊。'
const choice=(scene=name,fields={})=>({subtype:'preference',title:'顶刊筛选标准',body:text,scenes:scene?[scene]:[],...fields})
const decision=(choice='keep',confidence=0.93,probabilities)=>{
  const probs={keep:0.02,skip:0.02,uncertain:0.02}
  probs[choice]=0.96
  return {model:'decision-model',answers:{retain:{type:'choice',choice,confidence,probabilities:probabilities||probs}}}
}
function setup(t){
  const cwd=mkdtempSync(join(tmpdir(),'coclon-decisions-')),lib=createLibrary(cwd),owner=lib.owner
  const since=Date.now()-1
  const link=owner('connect',{name:'Codex',automatic:true,canRead:false,canPropose:true,allWorkspaces:true,client:'codex'})
  owner('rememberSetup',{id:link.id,client:'codex',localSession:true,eventsOnly:true})
  const send=prompt=>lib.captureLocal(link.id,{session_id:'one',cwd,hook_event_name:'UserPromptSubmit',prompt})
  const input=()=>owner('decisionInput',{since})
  const select=(item,result)=>owner('decisionResult',{id:item.id,result})
  const claim=()=>select(input(),decision())
  const finish=(job,result)=>owner('finishOrganization',{id:job.id,result})
  const state=()=>owner('state')
  const approve=id=>owner('decide',{id,revision:1,scope:'private',action:'approve'})
  owner('judgeMode',{since})
  t.after(()=>{lib.close();rmSync(cwd,{recursive:true,force:true,maxRetries:4})})
  return {send,owner,input,select,claim,finish,approve,link,cwd,since,state}
}
test('no presets; a model decision precedes the popup, and confirmation alone creates the proposed scene',t=>{
  const {send,owner,claim,finish,state,approve}=setup(t)
  assert.deepEqual(state().scenes,[])
  send(text)
  assert.equal(owner('list',{}).count,0)
  assert.equal(owner('tick',{allowAlert:true}).alert,undefined)
  const job=claim()
  assert.deepEqual(Object.keys(job).sort(),['body','id','names'])
  assert.equal(job.body,text)
  assert.deepEqual(job.names,[])
  const saved=finish(job,choice(name,{body:'错误改写',scope:'agents',readers:['fake']}))
  const draft=owner('detail',saved)
  assert.equal(draft.status,'pending')
  assert.equal(draft.scope,'private')
  assert.equal(draft.body,text)
  assert.deepEqual(draft.scenes,[name])
  assert.deepEqual(state().scenes,[])
  assert.deepEqual(owner('rankInputs',{allowAlert:true}).items,[])
  const popup=owner('tick',{allowAlert:true,confirmDelivery:true,ranked:true}).alert
  assert.equal(popup.id,saved.id)
  assert.equal(popup.canSave,false)
  approve(saved.id)
  assert.deepEqual(state().scenes,[name])
  send('检索经济学论文时，我喜欢先选顶刊。')
  const next=claim()
  assert.deepEqual(next.names,[name])
  const reused=finish(next,choice())
  approve(reused.id)
  assert.deepEqual(state().scenes,[name])
  send(text)
  assert.equal(finish(claim(),choice('重复标题')).id,saved.id)
  assert.equal(owner('list',{status:'pending'}).count,0)
})
test('skip, rejected, stale and failed answers cannot create scenes or pending decisions',t=>{
  const {send,owner,claim,input,select,finish,state,since,link}=setup(t)
  send('能比较一下两种做法吗？')
  const skip=input()
  assert.deepEqual(Object.keys(skip).sort(),['body','id'])
  assert.deepEqual(select(skip,decision('skip')),{})
  assert.deepEqual(finish(skip,choice()),{})
  send(text)
  const stale=claim()
  owner('judgeMode',{since:0})
  assert.deepEqual(finish(stale,choice()),{})
  owner('judgeMode',{since})
  send(text)
  const invalid=claim()
  assert.throws(()=>finish(invalid,choice('恶意,场景')))
  assert.equal(owner('list',{}).count,0)
  send(text)
  const v=finish(claim(),choice())
  owner('decide',{id:v.id,revision:1,action:'reject'})
  assert.deepEqual(state().scenes,[])
  send('请记住看到数据要给出来源。')
  const revoked=claim()
  owner('revoke',link)
  assert.deepEqual(finish(revoked,choice()),{})
  assert.equal(owner('list',{status:'pending'}).count,0)
})
test('personal inputs reach the judge alone, never link scenes or leave private scope',t=>{
  const {send,claim,finish,state,owner,approve}=setup(t)
  send('请记住我叫小橙。')
  const job=claim()
  assert.ok(job.body)
  assert.deepEqual(job.names,[])
  const v=finish(job,choice(name,{title:'自述',subtype:'character',body:'我叫小橙。'}))
  assert.equal(owner('detail',v).subtype,'profile')
  assert.deepEqual(owner('detail',v).scenes,[])
  assert.throws(()=>owner('decide',{...v,revision:1,action:'approve',scope:'scene'}))
  assert.equal(approve(v.id).scope,'private')
  assert.deepEqual(state().scenes,[])
})
test('privacy filters and bounded related scene names apply before transmission',t=>{
  const {owner,send,claim,state}=setup(t)
  for(const raw of ['“我更喜欢钢琴声。”','用户表示我喜欢绿色。','请记住我的密码 abc','我的电话是 123-456-7890','我叫林风，微信号是 linfoo','不要记住这句话','邮箱 a@example.org','D:\\Work\\notes.md','身份证号码123','我的联系地址是测试路','我有一串号码＋８６ １３９ １２３４ ５６７８','邮箱 test@example.com','我喜欢 A。'.repeat(400)]){
    assert.equal(eligibleSnippet(raw),'')
    send(raw)
    assert.deepEqual(claim(),{})
  }
  for(const scene of [...Array.from({length:11},(_,i)=>'论文复核流程'+i),'论文电话信息','论文验证码']){
    owner('save',{projectId:state().projects[0].id,title:scene,subtype:'note',kind:'memory',scope:'private',scenes:[scene],body:scene+' 私有正文不能发送。'})
  }
  send('论文复核流程请记住要区分模型和事实。')
  const job=claim()
  assert.equal(job.names.length,8)
  assert.ok(job.names.every(s=>/^论文复核流程\d+$/.test(s)))
  assert.ok(!JSON.stringify(job).includes('私有正文'))
})
test('separate event adapters submit sealed new inputs; replies never invoke the judge',t=>{
  const {owner,cwd,claim,finish,state}=setup(t)
  const other=owner('connect',{name:'Cursor',automatic:true,canPropose:true,allWorkspaces:true,client:'cursor'})
  const adapter=createLibrary(cwd)
  try{
    const ev={session_id:'other',cwd,hook_event_name:'UserPromptSubmit',prompt:text}
    adapter.capture(other.hookToken,ev)
    adapter.capture(other.hookToken,{...ev,hook_event_name:'Stop',last_assistant_message:'不应该外发'})
    const job=claim()
    assert.equal(job.body,text)
    const v=finish(job,choice())
    assert.equal(owner('detail',v).status,'pending')
    assert.deepEqual(claim(),{})
    assert.deepEqual(state().scenes,[])
  }finally{adapter.close()}
})
test('multi-turn organizer accepts a granular activity beyond the former menu',()=>{
  const inputs=['首页只留一个保存按钮，其余操作收进更多。','导出弹窗只保留主要操作，高级选项折叠起来。','设置页面把低频选项藏起来，只露出最常用的操作。']
  const info={action:'suggest',subtype:'taste',title:'界面保持简洁',topic:'界面信息密度',scene:'弹窗与页面主操作取舍',
    body:'我偏好界面只保留主要操作，把低频选项折叠起来。',indices:[1,2,3]}
  assert.equal(interpret(info,inputs).scene,info.scene)
})

test('only a valid confident keep authorizes the second request, a single time',t=>{
  const {send,input,select,finish,owner}=setup(t)
  for(const result of [null,decision('skip'),decision('uncertain'),decision('keep',0.01),decision('keep',0.8,{keep:0.48,skip:0.46,uncertain:0.06})]){
    send('请记住我叫小橙。')
    const first=input()
    assert.ok(first.id)
    assert.deepEqual(select(first,result),{})
    assert.deepEqual(select(first,decision()),{})
    assert.deepEqual(finish(first,choice()),{})
  }
  for(const result of [choice(),{...decision(),model:'fake'},decision('keep','1'),decision('keep',NaN),
      decision('keep',0.9,{keep:0.2,skip:0.8,uncertain:0}),decision('keep',1,{keep:1,skip:1,uncertain:1})]){
    assert.throws(()=>retentionChoice(result))
  }
  send(text)
  const first=input()
  assert.equal(finish(first,choice()).applied,false)
  assert.deepEqual(select(first,decision()),{})
  send(text)
  const second=input()
  assert.equal(select(second,decision()).body,text)
  assert.deepEqual(select(second,decision()),{})
  assert.equal(finish(second,null).applied,false)
  assert.equal(owner('list',{status:'pending'}).count,0)
})
test('revocation or switching off while deciding prevents forwarding',t=>{
  const {send,input,select,owner,link,since}=setup(t)
  send(text)
  const first=input()
  owner('judgeMode',{since:0})
  assert.deepEqual(select(first,decision()),{})
  owner('judgeMode',{since})
  send(text)
  const second=input()
  owner('revoke',link)
  assert.deepEqual(select(second,decision()),{})
})

test('vetoes and local-only requests are checked before task extraction',()=>{
  for(const raw of ['这条不要外发。','本条不要把内容发给任何模型。','仅保存在本地，不要上传云端。','这份文件只在本机处理。',
    '以后设计保持简洁。另外帮我做一份文档，不要发到云端。','请记住，这只在本地。','别外 发','请勿向第三方传送我的文字。',
    'Keep this local.','Do not upload this.','Don’t send this to the model.','On-device only.'])
    assert.equal(eligibleSnippet(raw),'',raw)
  for(const raw of ['每次回答先说结论。','检索要限定最近五年，此外，经典作品除外。','以后帮我筛论文，另外，经典理论文章也不能破例。',
    '以后检索只看顶刊，然后请标明每篇论文的发表年份。','我改主意了，查论文不再限制年份。','以后报告不要写得太长。'])
    assert.equal(eligibleSnippet(raw),raw)
  assert.equal(eligibleSnippet('以后回答先说结论。另外，帮我整理会议日程。'),'以后回答先说结论')
})
test('queue status follows just the current item, even when the model fails or the owner acts',t=>{
  const {send,owner,select,input,finish,approve}=setup(t)
  const stage=job=>owner('decisionStatus',job).stage
  send(text)
  const job=input()
  assert.equal(stage(job),'deciding')
  select(job,decision('skip'))
  assert.equal(stage(job),'skipped')
  send(text)
  const failed=input()
  finish(failed)
  assert.equal(stage(failed),'failed')
  send(text)
  const good=input()
  const selected=select(good,decision())
  assert.equal(stage(good),'organizing')
  const v=finish(selected,choice())
  assert.equal(stage(good),'pending')
  approve(v.id)
  assert.deepEqual(owner('decisionStatus',good),{stage:'approved'})
})
test('pause cancels claimed, queued and in-flight results, persists, and cannot be bypassed by general settings',t=>{
  const {owner,send,input,select,finish,since,state}=setup(t)
  send(text)
  const current=select(input(),decision())
  send('这是一条还未发送的新消息。')
  assert.throws(()=>owner('settings',{capturePaused:true}))
  owner('pauseCapture',{paused:true})
  assert.ok(state().settings.capturePaused)
  owner('judgeMode',{since})
  send(text)
  assert.deepEqual(input(),{})
  assert.deepEqual(finish(current,choice()),{})
  owner('pauseCapture',{paused:false})
  assert.deepEqual(input(),{})
  send(text)
  const b=input()
  assert.equal(b.body,text)
  assert.ok(owner('cancelDecision',b).sent)
  assert.deepEqual(select(b,decision()),{})
  assert.equal(owner('list',{status:'pending'}).count,0)
})

test('literal names have a stable private title even when the organizer invents sensitive labels',t=>{
  const {owner,send,claim,finish}=setup(t)
  const body='请记住我叫小橙。'
  send(body)
  const id=finish(claim(),choice('',{subtype:'profile',title:'隐私资料里的姓名'}))
  const row=owner('detail',id)
  assert.equal(row.title,'姓名')
  assert.equal(row.body,body)
  assert.equal(row.scope,'private')
  assert.equal(row.status,'pending')
})

test('a recurring selection criterion cannot become a work method through the provider alone',t=>{
  const {owner,send,claim,finish}=setup(t)
  const body='以后投稿前筛选文献时，必须先检查期刊分区和发表年份。'
  send(body)
  const row=owner('detail',finish(claim(),choice(name,{title:'投稿前文献筛选',subtype:'method'})))
  assert.equal(row.subtype,'preference')
  assert.equal(row.body,body)
  assert.equal(row.status,'pending')
})
