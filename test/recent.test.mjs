import test from 'node:test'
import assert from 'node:assert/strict'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,rmSync,appendFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createLibrary} from '../lib/library.mjs'
import {enableReminders} from '../lib/detect.mjs'
import {desktopRecent,recentTurn,forwardRecent,followCodex} from '../lib/recent.mjs'

function setup(t){
  const home=mkdtempSync(join(tmpdir(),'coclon-recent-'))
  const prior=process.env.COCLON_ISOLATED
  process.env.COCLON_ISOLATED='1'
  const root=join(home,'test-client')
  const dir=join(root,'sessions','2024','02','15')
  mkdirSync(dir,{recursive:true})
  const lib=createLibrary(home)
  const recent=desktopRecent(home,lib)
  t.after(()=>{
    recent.close();lib.close()
    if(prior===undefined)delete process.env.COCLON_ISOLATED
    else process.env.COCLON_ISOLATED=prior
    rmSync(home,{recursive:true,force:true,maxRetries:5})
  })
  const file=join(dir,'rollout-one.jsonl')
  const header=(source='vscode')=>JSON.stringify({type:'session_meta',payload:{cwd:home,source,base_instructions:'x'.repeat(19500)}})+'\n'
  const line=(payload,at=Date.now())=>JSON.stringify({timestamp:new Date(at).toISOString(),type:'event_msg',payload})+'\n'
  const user=s=>line({type:'user_message',message:s})
  const reply=s=>line({type:'agent_message',phase:'final_answer',message:s})
  writeFileSync(file,header()+user('请记住我叫小林'))
  return {home,lib,owner:lib.owner,recent,file,root,header,line,user,reply}
}

test('Codex opt-in reads only new user/final events, includes misses, refuses private data and stale replies',t=>{
  const {owner,recent,file,user,reply,line,header}=setup(t)
  assert.throws(()=>recent.enable(false))
  assert.equal(recent.read().enabled,false)
  recent.enable(true)
  assert.equal(recent.read().input,undefined)
  const raw=Buffer.from(user('把这几句简单列一下'))
  appendFileSync(file,raw.subarray(0,raw.length-5))
  assert.equal(recent.read().input,undefined)
  appendFileSync(file,raw.subarray(raw.length-5))
  assert.equal(recent.read().input,'把这几句简单列一下')
  assert.equal(owner('list',{status:'pending'}).count,0)
  appendFileSync(file,line({type:'agent_message',phase:'commentary',message:'处理中'})+
    line({type:'reasoning',message:'ignore'})+JSON.stringify({type:'response_item',payload:{type:'message',content:['ignore']}})+'\n')
  assert.equal(recent.read().reply,'')
  appendFileSync(file,reply('我叫小周'))
  assert.equal(recent.read().reply,'我叫小周')
  assert.equal(owner('list',{status:'pending'}).count,0)
  const old=recent.read().id
  appendFileSync(file,user('帮我看一下这句'))
  recent.clear(old)
  assert.equal(recent.read().reply,'')
  const second=file.replace('one','two')
  writeFileSync(second,header()+user('第二个窗口'))
  assert.equal(recent.read().input,'第二个窗口')
  appendFileSync(file,reply('第一个窗口的回答'))
  assert.equal(recent.read().reply,'')
  appendFileSync(second,line({type:'task_complete',last_agent_message:'正确的回答'}))
  assert.equal(recent.read().reply,'正确的回答')
  appendFileSync(file,user('请不要记录这条消息')+reply('不要显示'))
  assert.equal(recent.read().excluded,true)
  appendFileSync(file,user('密码是12345'))
  assert.equal(recent.read().input,undefined)
  writeFileSync(file.replace('one','child'),header({subagent:'other'})+user('请记住我叫小王'))
  appendFileSync(file,line({type:'user_message',message:'请记住我叫旧人'},Date.now()-50000))
  assert.equal(recent.read().input,undefined)
  assert.equal(owner('list',{status:'pending'}).count,0)
  appendFileSync(file,user('请记住我叫小周'))
  assert.equal(recent.read().input,'请记住我叫小周')
  assert.equal(owner('list',{status:'pending'}).count,1)
  assert.equal(owner('state').links[0].canRead,false)
  recent.clear(recent.read().id)
  assert.equal(recent.read().input,undefined)
  assert.equal(owner('list',{status:'pending'}).count,1)
})

test('switch only removes owned Codex events, restart and revocation cannot replay history',t=>{
  const {recent,home,lib,owner,root,file,user}=setup(t)
  const hooks=join(root,'hooks.json')
  writeFileSync(hooks,JSON.stringify({hooks:{Stop:[{hooks:[{type:'command',command:'keep'}]}]}}))
  enableReminders(home,owner,{confirm:true,ids:['codex']})
  const link=owner('state').links[0]
  recent.enable(true)
  assert.equal(owner('state').links[0].id,link.id)
  assert.equal(JSON.parse(readFileSync(hooks)).hooks.Stop.length,1)
  assert.ok(!existsSync(join(root,'config.toml')))
  appendFileSync(file,user('我想看看'))
  assert.ok(recent.read().input)
  recent.close()
  const next=desktopRecent(home,lib)
  try{
    assert.equal(next.read().input,undefined)
    owner('revoke',link);next.revoked(link.id)
    appendFileSync(file,user('请记住我叫小周'))
    assert.equal(next.read().input,undefined)
    assert.equal(owner('list',{status:'pending'}).count,0)
  }finally{next.close()}
})

test('starting during a turn picks up only its new final answer, never the pre-existing prompt',t=>{
  const {recent,owner,file,reply,line}=setup(t)
  recent.enable(true)
  appendFileSync(file,reply('这是刚刚给出的结果。'))
  const view=recent.read()
  assert.equal(view.input,'')
  assert.equal(view.reply,'这是刚刚给出的结果。')
  recent.clear(view.id)
  appendFileSync(file,line({type:'task_complete',last_agent_message:'这是刚刚给出的结果。'}))
  assert.equal(recent.read().reply,undefined)
  assert.equal(owner('list',{status:'pending'}).count,0)
})

test('recent previews expire and only a matching turn can receive a final answer',()=>{
  let now=1
  const turn=recentTurn(()=>now)
  turn.message('Codex','a','未命中的消息',1,'t2')
  turn.answer('a','上一轮',2,'t1')
  assert.equal(turn.read().reply,'')
  turn.answer('a','当前轮',2,'t2')
  assert.equal(turn.read().reply,'当前轮')
  now+=1800000
  assert.deepEqual(turn.read(),{})
})

test('manual organization is a private editable draft only, assistant text cannot imply a personal trait',t=>{
  const {owner}=setup(t)
  const result={title:'做事顺序',subtype:'character',scenes:[],body:'先做手边的事。'}
  const draft=owner('recentDraft',{body:'我觉得先做手边的事更有用。',reply:true,result})
  assert.equal(draft.scope,'private')
  assert.equal(draft.subtype,'note')
  assert.equal(draft.body,result.body)
  assert.equal(draft.original,'我觉得先做手边的事更有用。')
  assert.throws(()=>owner('recentDraft',{body:'验证码是123456',result}))
  assert.throws(()=>owner('recentDraft',{body:'摘要',result:{...result,body:'密码是abc'}}))
  assert.equal(owner('list',{}).count,0)
})

test('other clients use opt-in local IPC for authorized events and expose no replies to automatic capture',async t=>{
  const {owner,lib,home,recent}=setup(t)
  const root=join(home,'test-claude')
  mkdirSync(root);writeFileSync(join(root,'settings.json'),'{}')
  enableReminders(home,owner,{confirm:true,ids:['claude']})
  const cmd=JSON.parse(readFileSync(join(root,'settings.json'))).hooks.UserPromptSubmit[0].hooks[0].command
  const send=event=>lib.capture(cmd.split(' ').at(-1),{session_id:'abc',cwd:home,...event},info=>forwardRecent(info,event))
  const input={hook_event_name:'UserPromptSubmit',prompt:'帮忙整理一下'}
  send(input)
  assert.equal(recent.read().input,undefined)
  recent.toggle({confirm:true,enabled:true})
  await delay(100)
  send(input)
  await delay(100)
  assert.equal(recent.read().input,input.prompt)
  send({hook_event_name:'Stop',last_assistant_message:'请记住我叫小王'})
  await delay(100)
  assert.equal(recent.read().reply,'请记住我叫小王')
  assert.equal(owner('list',{status:'pending'}).count,0)
  recent.toggle({confirm:true,enabled:false})
  assert.equal(recent.read().input,undefined)
})

test('legacy and typed Codex copies collapse in either order without discarding another turn or edit',t=>{
  const {file,root,user,line}=setup(t)
  const events=[]
  const tail=followCodex(join(root,'sessions'),e=>{if(e.role==='user')events.push(e.text)})
  t.after(()=>tail.close())
  const start=turn_id=>line({type:'task_started',turn_id})
  const typed=(turn_id,text)=>line({type:'item_completed',turn_id,
    item:{type:'UserMessage',content:[{type:'text',text},{type:'file',text:'附件不得读取'}]}})
  const original='请记住我喜欢白色背景。'
  const revised='改成深色背景。'
  appendFileSync(file,start('a')+user(original))
  tail.poll(true)
  appendFileSync(file,typed('a',original)+typed('a',revised)+user(revised))
  tail.poll(true)
  assert.deepEqual(events,[original,revised])
  appendFileSync(file,start('b')+typed('b',original)+user(original)+line({type:'task_complete'}))
  tail.poll(true)
  assert.deepEqual(events,[original,revised,original])
  appendFileSync(file,typed('a',original))
  tail.poll(true)
  assert.deepEqual(events,[original,revised,original])
  appendFileSync(file,user(original)+typed(undefined,original)+user(original))
  tail.poll(true)
  assert.deepEqual(events,[original,revised,original,original,original])
})

test('clearing a matching preview cancels just its unsent decision, even with a late mirror event',t=>{
  const {file,owner,recent,line,user}=setup(t)
  const since=Date.now()-1
  owner('judgeMode',{since})
  recent.enable(true)
  const first='请记住以后写文档先写结论。'
  const second='以后检索论文要补上摘要。'
  appendFileSync(file,user(first))
  const prev=recent.read()
  assert.equal(prev.stage,'queued')
  assert.equal('captureId' in prev,false)
  appendFileSync(file,line({type:'turn_started',turn_id:'next'})+user(second))
  const next=recent.read()
  assert.equal(next.stage,'queued')
  recent.clear(prev.id)
  assert.equal(recent.read().id,next.id)
  recent.clear(next.id)
  appendFileSync(file,line({type:'item_completed',turn_id:'next',
    item:{type:'UserMessage',content:[{type:'text',text:second}]}}))
  assert.equal(recent.read().id,undefined)
  const job=owner('decisionInput',{since})
  assert.equal(job.body,first)
  owner('finishOrganization',{id:job.id})
  assert.deepEqual(owner('decisionInput',{since}),{})
})

test('full pause survives a desktop restart and resumes at EOF without replies, pending lines or delayed prompts',t=>{
  const {file,home,owner,recent,user,reply,header,line}=setup(t)
  const since=Date.now()-1
  owner('judgeMode',{since})
  recent.enable(true)
  appendFileSync(file,user('请记住我叫小周。')+user('这一行即将被中断。').slice(0,-8))
  assert.equal(recent.read().stage,'queued')
  owner('pauseCapture',{paused:true})
  recent.pause(true)
  appendFileSync(file,'\n'+user('暂停前半段。'))
  assert.equal(recent.read().id,undefined)
  assert.deepEqual(owner('decisionInput',{since}),{})
  recent.close()
  const resumed=createLibrary(home)
  const restart=desktopRecent(home,resumed)
  try{
    resumed.owner('judgeMode',{since})
    assert.equal(restart.read().capturePaused,true)
    const another=join(dirname(file),'rollout-while-paused.jsonl')
    writeFileSync(another,header()+user('暂停时的新会话。'))
    appendFileSync(file,user('暂停后半段。'))
    assert.equal(restart.read().id,undefined)
    resumed.owner('pauseCapture',{paused:false})
    restart.pause(false)
    appendFileSync(file,reply('上一轮的迟到回复。')+
      line({type:'user_message',message:'启动前产生但迟到的输入。'},Date.now()-5000))
    appendFileSync(another,reply('暂停时新建会话的迟到回复。'))
    assert.equal(restart.read().id,undefined)
    assert.deepEqual(resumed.owner('decisionInput',{since}),{})
    const fresh='请记住我喜欢柔和的光线。'
    appendFileSync(another,user(fresh))
    assert.equal(restart.read().input,fresh)
    assert.equal(resumed.owner('decisionInput',{since}).body,fresh)
  }finally{restart.close();resumed.close()}
})

test('authorized event IPC drops delayed events after pause and supports preview cancellation',async t=>{
  const {owner,lib,home,recent}=setup(t)
  const root=join(home,'test-claude')
  mkdirSync(root);writeFileSync(join(root,'settings.json'),'{}')
  enableReminders(home,owner,{confirm:true,ids:['claude']})
  const cmd=JSON.parse(readFileSync(join(root,'settings.json'))).hooks.UserPromptSubmit[0].hooks[0].command
  const token=cmd.split(' ').at(-1)
  const since=Date.now()-1
  owner('judgeMode',{since})
  recent.toggle({confirm:true,enabled:true})
  owner('pauseCapture',{paused:true})
  recent.pause(true)
  const paused={session_id:'live',cwd:home,hook_event_name:'UserPromptSubmit',prompt:'请记住喜欢水墨画。',observedAt:Date.now()}
  const unexpected=()=>assert.fail('paused event should not be forwarded')
  lib.capture(token,paused,unexpected)
  await delay(30)
  owner('pauseCapture',{paused:false})
  recent.pause(false)
  await delay(30)
  lib.capture(token,paused,unexpected)
  assert.deepEqual(owner('decisionInput',{since}),{})
  const fresh={...paused,prompt:'请记住我习惯先写提纲。',observedAt:Date.now()}
  lib.capture(token,fresh,info=>forwardRecent(info,fresh))
  for(let i=0;i<100&&!recent.read(false).id;i++)await delay(20)
  const view=recent.read()
  assert.equal(view.input,fresh.prompt)
  assert.equal(view.stage,'queued')
  const delayed={...fresh,hook_event_name:'Stop',observedAt:fresh.observedAt-1,last_assistant_message:'旧一轮的迟到回复'}
  lib.capture(token,delayed,info=>forwardRecent(info,delayed))
  await delay(75)
  assert.equal(recent.read().reply,'')
  recent.clear(view.id)
  assert.deepEqual(owner('decisionInput',{since}),{})
})
