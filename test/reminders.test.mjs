import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createLibrary} from '../lib/library.mjs'
import {fromPrompt,explicitReminder,promptFragment} from '../lib/classify.mjs'
import {detectClients,enableReminders} from '../lib/detect.mjs'
import {detachClient,updateReminders} from '../lib/clients.mjs'
import {apply} from '../integrations/dsh/observer.mjs'
import YAML from '../vendor/yaml/index.cjs'

const example='先找几份资料，请注意我只关注近两年的研究，然后你记住以后查论文时列出关键论文，并把每篇摘要翻译成中文附上。'
test('standing request inside a task keeps its qualifier and translation format, excludes tasks and refuses quoted instructions',()=>{
  const input=example+'另外，帮我整理会议日程。'
  const v=fromPrompt(input)
  assert.equal(v.subtype,'preference')
  assert.deepEqual(v.scenes,['学术研究'])
  assert.equal(v.body,'我只关注近两年的研究，以后查论文时列出关键论文，并把每篇摘要翻译成中文附上')
  assert.equal(promptFragment(input),'请注意我只关注近两年的研究，然后你记住以后查论文时列出关键论文，并把每篇摘要翻译成中文附上')
  assert.ok(explicitReminder(promptFragment(input)))
  assert.equal(fromPrompt('帮我找一下，另外请记住以后查论文都要把摘要翻译好附上。').subtype,'preference')
  for(const s of ['请翻译下面的对话，然后你记住以后写汇报要用中文。','把摘要翻译好附上。','同事说，记住以后别用英文标题。',
    '比如我说，记住以后用自然光。','他告诉我，然后你记住以后用蓝色。','请润色下面这段话，记住以后摘要翻译成中文。',
    '请翻译：记住以后用英文标题。','以下是示例，记住以后标题用黑色。',example+'不要保存。',example+'密码是 abc。',example+'例如我刚才这样说，为什么没提醒呢？'])
    assert.equal(fromPrompt(s),null,s)
})

function fixture(t){
  const home=mkdtempSync(join(tmpdir(),'coclon-alerts-'))
  const env=process.env
  process.env={...env,COCLON_ISOLATED:'1'}
  const lib=createLibrary(home)
  t.after(()=>{lib.close();process.env=env;rmSync(home,{recursive:true,force:true,maxRetries:5})})
  const add=(...parts)=>{const root=join(home,...parts);mkdirSync(root,{recursive:true});return root}
  return {home,lib,owner:lib.owner,add}
}
test('short explicit first-person names pass length checks only and stay private',()=>{
  for(const prompt of ['请记住我叫小周','记住我叫林','请你记住，我叫小周。','请帮我记一下我叫Jo']) {
    const result=fromPrompt(prompt)
    assert.equal(result?.subtype,'profile',prompt)
    assert.deepEqual(result.scenes,[])
    assert.ok(result.body.startsWith('我叫'))
  }
  for(const text of ['我叫小周','请记住我叫','请记住我叫谁','请记住我叫什么。','请记住我叫你','请记住我叫小周吗？',
    '他告诉我，请记住我叫小周','请记住我叫小周，不要保存','请记住我叫小周，密码是 abc','请记住就好','请记住我叫12'])
    assert.equal(fromPrompt(text),null,text)
})

test('explicit reminders render without Stop and missing receipts retry without consuming the cooldown',t=>{
  const {home,lib,owner}=fixture(t)
  const now=Date.now
  let clock=now()
  Date.now=()=>clock
  t.after(()=>{Date.now=now})
  const grant=owner('connect',{name:'A',client:'codex',canPropose:true,allWorkspaces:true})
  const capture=prompt=>lib.capture(grant.hookToken,{hook_event_name:'UserPromptSubmit',prompt,session_id:'review',cwd:home})
  const tick=()=>owner('tick',{confirmDelivery:true,allowAlert:true,ranked:true,since:clock-10000})
  const prompt='请记住我叫小周'
  const one=capture(prompt)
  assert.ok(one.id)
  assert.equal(owner('detail',one).scope,'private')
  assert.deepEqual(owner('modelJob',{since:clock-1,id:one.id}),{})
  clock+=500
  const first=tick()
  assert.equal(first.alert.subtype,'profile')
  assert.ok(first.delivery && !first.alert.canSave && !first.alert.organize)
  assert.ok(!JSON.stringify(first).includes('小周'))
  const retry=tick()
  assert.equal(retry.alert.id,one.id)
  assert.equal(owner('delivered',{ticket:first.delivery}).ok,false)
  assert.equal(owner('delivered',{ticket:retry.delivery}).ok,true)
  assert.equal(owner('delivered',{ticket:retry.delivery}).ok,false)
  assert.equal(capture(prompt).duplicate,true)
  clock+=61000
  assert.equal(tick().alert,undefined)
  assert.equal(capture(prompt).duplicate,true)
  clock+=500
  assert.equal(tick().alert.id,one.id)
  assert.equal(owner('list',{status:'pending'}).count,1)
  owner('decide',{id:one.id,revision:1,action:'approve',scope:'private'})
  clock+=61000
  capture(prompt)
  clock+=500
  assert.equal(tick().alert,undefined)
  capture(example)
  clock+=500
  assert.deepEqual(owner('rankInputs',{allowAlert:true}).items,[])
  assert.equal(tick().alert.organize,true)
})

test('all projects is explicit, preserves scoped grants, isolates stops, and never grants recall',t=>{
  const {home,lib,owner,add}=fixture(t)
  const a=add('work-a'),b=add('work-b')
  const args={name:'A',client:'codex',canPropose:true,allWorkspaces:true}
  for(const options of [{client:'other'},{folder:a},{automatic:false,projectId:owner('state').projects[0].id},{canPropose:false,canRead:true}])
    assert.throws(()=>owner('connect',{...args,...options}))
  const old=owner('connect',{name:'legacy',canPropose:true,folder:a})
  const grant=owner('connect',args)
  const event={hook_event_name:'UserPromptSubmit',session_id:'reused',prompt:'以后写论文时我偏好列出每份数据的来源。',cwd:b}
  assert.throws(()=>lib.capture(grant.token,event))
  assert.equal(lib.capture(old.hookToken,event),false)
  for(const cwd of ['//remote/share','relative',join(home,'library.sqlite'),join(home,'missing')])
    assert.equal(lib.capture(grant.hookToken,{...event,cwd}),false)
  const one=lib.capture(grant.hookToken,event)
  assert.deepEqual(owner('modelJob',{since:Date.now()-5000,id:one.id,automatic:true}),{})
  const two=lib.capture(grant.hookToken,{...event,prompt:'以后演讲先留出提问时间。',cwd:a})
  assert.ok(one.id && two.id)
  assert.equal(owner('detail',one).scope,'private')
  assert.throws(()=>lib.bind(grant.token).recall({query:'论文'}))
  lib.capture(grant.hookToken,{...event,hook_event_name:'Stop'})
  const oldNow=Date.now
  const clock=oldNow()+3000
  Date.now=()=>clock
  try {
    assert.deepEqual(owner('rankInputs',{allowAlert:true}).items.map(i=>i.id),[one.id])
    const alert=owner('tick',{allowAlert:true,ranked:true,ranks:[{id:one.id,priority:90}],since:clock-5000}).alert
    assert.equal(alert.id,one.id)
    assert.equal(alert.count,1)
    assert.equal(alert.organize,true)
    assert.equal(alert.autoRoute,true)
    const job=owner('modelJob',{id:one.id,since:clock-5000,automatic:true})
    assert.equal(job.autoProject,true)
    assert.equal(job.body,event.prompt)
    assert.ok(!JSON.stringify(job).includes(home))
  }finally{Date.now=oldNow}
  owner('revoke',grant)
  assert.throws(()=>lib.capture(grant.hookToken,event))
})

test('reminder updates require confirmation and keep edited commands, unrelated settings and grants intact',t=>{
  const {home,owner,add}=fixture(t)
  const dir=add('test-client'),path=join(dir,'hooks.json')
  writeFileSync(path,'{"hooks":{"Stop":[{"hooks":[{"command":"keep","type":"command"}]}]}}')
  enableReminders(home,owner,{confirm:true,ids:['codex']})
  const [{id}]=owner('state').links
  const tool=owner('connect',{name:'tools',canRead:true,client:'codex'})
  const old=owner('setup',{id})
  delete old.runtime
  owner('rememberSetup',old)
  const read=()=>readFileSync(path,'utf8')
  const original=read()
  assert.throws(()=>updateReminders(home,owner,{ids:[id]}))
  assert.throws(()=>updateReminders(home,owner,{confirm:true,ids:[id,tool.id]}))
  assert.equal(read(),original)
  const changed=original.replace('adapter.mjs','modified.mjs')
  writeFileSync(path,changed)
  const refresh=()=>updateReminders(home,owner,{confirm:true,ids:[id]}).results[0]
  assert.equal(refresh().status,'failed')
  assert.equal(read(),changed)
  assert.deepEqual(owner('setup',{id}),old)
  writeFileSync(path,original)
  assert.equal(refresh().status,'updated')
  assert.equal(refresh().status,'existing')
  assert.deepEqual(JSON.parse(read()),JSON.parse(original))
  assert.equal(JSON.parse(read()).hooks.UserPromptSubmit[0].hooks[0].async,true)
  assert.equal(JSON.parse(read()).hooks.Stop[1].hooks[0].async,true)
  detachClient(home,owner('setup',{id}))
  assert.equal(JSON.parse(read()).hooks.Stop[0].hooks[0].command,'keep')
})

test('one confirmation installs five independent event bridges, repeats safely, leaves tools intact, and detaches',async t=>{
  const {home,owner,add}=fixture(t)
  const bin=add('test-bin')
  for(const name of ['codex','claude','cursor','hermes','dsh'])writeFileSync(join(bin,name+'.cmd'),'never run')
  const ids=detectClients(home).map(c=>c.id)
  const tools=join(add('test-client'),'config.toml')
  writeFileSync(tools,'# unrelated connection\n')
  assert.throws(()=>enableReminders(home,owner,{ids}))
  assert.equal(owner('state').links.length,0)
  const result=enableReminders(home,owner,{ids,confirm:true})
  assert.ok(result.results.length===5 && result.results.every(r=>r.status==='installed'),JSON.stringify(result))
  assert.ok(enableReminders(home,owner,{ids,confirm:true}).results.every(r=>r.status==='existing'))
  const links=owner('state').links
  assert.equal(links.length,5)
  assert.ok(links.every(l=>l.eventsOnly && l.allWorkspaces && !l.canRead && !l.lastHook))
  // Receipts from 1.6.0 did not carry a runtime marker. Updating them must
  // preserve the identities used for capture and for future detach.
  for(const {id} of links){
    const receipt=owner('setup',{id})
    assert.ok(receipt.runtime)
    delete receipt.runtime
    owner('rememberSetup',receipt)
  }
  assert.ok(owner('state').links.every(l=>l.updateReminder))
  const refresh=updateReminders(home,owner,{confirm:true,ids:links.map(l=>l.id)})
  assert.ok(refresh.results.every(r=>r.status==='updated'),JSON.stringify(refresh))
  assert.deepEqual(owner('state').links,links)
  const read=(...parts)=>readFileSync(join(home,...parts),'utf8')
  assert.equal(read('test-client','config.toml'),'# unrelated connection\n')
  assert.ok(!existsSync(join(home,'test-claude','.claude.json')))
  assert.ok(!existsSync(join(home,'test-cursor','.cursor','mcp.json')))
  assert.ok(!read('test-hermes','config.yaml').includes('mcp_servers'))
  const [patch]=YAML.parse(read('test-dsh','cordis.patch.yml'))
  assert.equal(patch.insert.length,1)
  assert.ok(!JSON.parse(readFileSync(patch.insert[0].config.key,'utf8')).token)
  const events={}
  let cwd
  apply({workingDirectory:{get:()=>cwd},on:(event,fn)=>{events[event]=fn}},patch.insert[0].config)
  const adapter=fileURLToPath(new URL('../bin/adapter.mjs',import.meta.url))
  const hermes=links.find(l=>l.client==='hermes')
  const plugin=join(home,'test-hermes','plugins','coclon_'+hermes.id.slice(0,8),'__init__.py')
  for(const name of ['alpha','beta']){
    cwd=add(name)
    for(const client of ids){
      const prompt='记住以后在'+name+'使用'+client+'时汇报先讲关键结论。'
      const session_id='session'
      if(client==='hermes'){
        const r=spawnSync('python',['-B','-c',[
          'import runpy,sys,threading','from types import SimpleNamespace',
          'ctx=SimpleNamespace(session_source=lambda:"cli",session_cwd=lambda:sys.argv[2],in_delegated_child=lambda **kw:False,fork_origin=lambda:False,turn_origin=lambda:False)',
          'module=runpy.run_path(sys.argv[1])',
          'gate=threading.Event()',
          'blocked=module["_worker"].submit(gate.wait,4)',
          'module["_deliver"](ctx,"UserPromptSubmit","session",sys.argv[3])',
          'gate.set()',
          'assert blocked.result() is True',
          'module["_worker"].shutdown(wait=True)'
        ].join('\n'),plugin,cwd,prompt],{windowsHide:true,encoding:'utf8'})
        assert.equal(r.status,0,r.stderr)
        assert.equal(r.stdout+r.stderr,'')
      }else if(client==='dsh'){
        const agent={session:{header:{id:session_id}}}
        const messages=[{role:'user',source:{kind:'user'},content:[{type:'text',text:prompt}]}]
        await events['agent/pre-step']({agent,messages},()=>{})
        await events['agent/turn-stopping']({agent})
      }else{
        const cursor=client==='cursor'
        const file=cursor?['test-cursor','.cursor','hooks.json']:['test-'+(client==='codex'?'client':'claude'),client==='codex'?'hooks.json':'settings.json']
        const hooks=JSON.parse(read(...file)).hooks
        if(!cursor)for(const handlers of Object.values(hooks))assert.equal(handlers[0].hooks[0].async,true)
        const command=(cursor?hooks.beforeSubmitPrompt[0]:hooks.UserPromptSubmit[0].hooks[0]).command
        const payload=cursor?{hook_event_name:'beforeSubmitPrompt',workspace_roots:name==='alpha'?[cwd,home]:[cwd],conversation_id:session_id,prompt}:
          {hook_event_name:'UserPromptSubmit',cwd,session_id,prompt}
        const run=spawnSync(process.execPath,['--disable-warning=ExperimentalWarning',adapter,'hook',home,command.split(' ').at(-1)],
          {windowsHide:true,input:JSON.stringify(payload),encoding:'utf8'})
        assert.equal(run.status,0)
        assert.equal(run.stderr,'')
        assert.deepEqual(JSON.parse(run.stdout),cursor?{continue:true}:{})
      }
      for(let i=0;i<120 && !owner('list',{status:'pending',query:prompt.slice(2)}).count;i++)
        await new Promise(r=>setTimeout(r,25))
      assert.equal(owner('list',{status:'pending',query:prompt.slice(2)}).count,1,client+' '+name)
    }
  }
  assert.equal(owner('list',{status:'pending'}).count,10)
  assert.ok(owner('state').links.every(l=>l.lastHook))
  for(const link of links){
    detachClient(home,owner('setup',link))
    owner('revoke',link)
  }
  assert.ok(!existsSync(plugin) && !existsSync(join(home,'test-dsh','cordis.patch.yml')))
  assert.equal(read('test-client','config.toml'),'# unrelated connection\n')
  assert.equal(owner('state').links.length,0)
})

test('failure is local to one client and only the confirmed list is eligible',t=>{
  const {home,owner,add}=fixture(t)
  const dir=add('test-client')
  writeFileSync(join(dir,'hooks.json'),'invalid')
  writeFileSync(join(add('test-bin'),'cursor.cmd'),'unrelated')
  writeFileSync(join(add('test-bin'),'claude.cmd'),'unrelated')
  const {results}=enableReminders(home,owner,{confirm:true,ids:['codex','cursor','hermes']})
  assert.deepEqual(results.map(r=>r.status),['failed','installed','failed'])
  assert.deepEqual(owner('state').links.map(l=>l.client),['cursor'])
  assert.equal(readFileSync(join(dir,'hooks.json'),'utf8'),'invalid')
})
