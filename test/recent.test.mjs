import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,mkdirSync,rmSync,appendFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {createLibrary} from '../lib/library.mjs'
import {enableReminders} from '../lib/detect.mjs'
import {desktopRecent,recentTurn,forwardRecent} from '../lib/recent.mjs'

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
