import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,readFileSync,writeFileSync,mkdirSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createLibrary } from '../lib/library.mjs'
import { annotation, modelAllowed } from '../lib/recognition.mjs'
import { fromPrompt } from '../lib/classify.mjs'
import { configuration } from '../lib/connection-config.mjs'
import { installCodex, detachCodex } from '../lib/client-setup.mjs'

function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),'可可龙 QA-'))
  const active=[]
  const open=()=>{
    const lib=createLibrary(dir)
    active.push(lib)
    return lib
  }
  t.after(()=>{
    for (const s of active)s.close()
    rmSync(dir,{recursive:true,force:true,maxRetries:4})
  })
  const lib=open(),owner=lib.owner
  const projectId=owner('state').projects[0].id
  const grant=owner('connect',{name:'测试连接',projectId,canRead:true,canPropose:true,folder:dir,scenes:['视频创作']})
  const client=lib.bind(grant.token)
  const capture=prompt=>lib.capture(grant.hookToken,{cwd:dir,hook_event_name:'UserPromptSubmit',session_id:'abc',prompt})
  const decide=(v,action,rest)=>owner('decide',{id:v.id,revision:v.revision,action,...rest})
  return {dir,open,lib,projectId,owner,grant,client,capture,decide}
}
const taste={kind:'judgment',title:'画面',subtype:'taste',body:'短片采用自然光',scenes:['视频创作']}
const note={kind:'memory',title:'摘要',body:'会议要对照原始材料。'}
const data={...taste,files:[],scope:'scene',evidence:'private-canary-078'}

test('editing a generated title before approval removes the old quote from every agent-visible field',t=>{
  const {capture,owner,client,decide}=temp(t)
  const original='以后剪辑短片时，我偏好自然的现场声。'
  const p=capture(original)
  const value=owner('open',p)
  assert.ok(value.titleDerived)
  const body='短片转场时保留现场声，人物对白除外。'
  const accepted=decide(p,'approve',{scope:'project',changes:{body,title:value.title}})
  assert.equal(accepted.title,body)
  assert.equal(accepted.evidence,original)
  const seen=client.recall({query:'现场声'})
  assert.equal(seen.length,1)
  assert.equal(seen[0].title,body)
  assert.ok(!JSON.stringify(seen).includes(original))
  assert.deepEqual(client.recall({query:'偏好'}),[])
  const next=owner('save',{id:accepted.id,revision:accepted.revision,scope:'project',body:'短片保留现场声。'})
  assert.equal(next.title,next.body)
  const manual=owner('save',{id:next.id,revision:next.revision,scope:'project',title:'自己的标题',body:'短片中的声音'})
  const after=owner('save',{id:manual.id,revision:manual.revision,scope:'project',body:'再次编辑'})
  assert.equal(after.title,'自己的标题')
})

test('a follow-up request is outside the proposed quote, but refusal and sensitive data are checked first',t=>{
  const {owner,capture}=temp(t)
  const since=Date.now()-1000
  const start='始终注意，在任何项目里界面都要用低饱和的配色，留出边距'
  const tail='此外还请帮我整理一下另一份材料'
  const candidate=owner('detail',capture(start+'。'+tail))
  assert.equal(candidate.body,start)
  assert.equal(candidate.evidence,start)
  assert.equal(candidate.subtype,'taste')
  assert.deepEqual(candidate.scenes,[])
  assert.equal(owner('modelJob',{since}).body,start)
  assert.equal(capture(start+'。'+tail+'，这句话别归档。'),false)
  assert.equal(capture(start+'。'+tail+'，验证码是 123000。'),false)
  assert.equal(owner('list',{status:'pending'}).count,1)
})

test('strong personal disclosure cannot be made public by an agent label, a title, or a revision',t=>{
  const {owner,projectId,client,decide}=temp(t)
  const other=owner('project',{name:'第二个项目'}).id
  const proposal=client.propose({...note,subtype:'note',body:'我是一个很慢热的人，需要时间熟悉对方。',scenes:['视频创作']})
  const v=owner('detail',proposal)
  assert.equal(v.kind,'judgment')
  assert.equal(v.subtype,'character')
  assert.deepEqual(v.scenes,[])
  assert.throws(()=>decide(v,'approve',{scope:'project',changes:{kind:'memory',subtype:'note'}}))
  const good=decide(v,'approve',{scope:'private'})
  assert.throws(()=>owner('save',{id:good.id,revision:good.revision,kind:'memory',subtype:'note',scope:'project'}))
  owner('save',{...note,projectId:other,body:'我毕业于一所艺术学院。',kind:'judgment',subtype:'profile',scope:'private'})
  assert.equal(owner('list',{personalOnly:true}).count,2)
  assert.equal(owner('list',{projectId:other}).count,0)
  assert.equal(owner('list',{projectId}).count,0)
  const target=owner('save',{...note,projectId,scope:'project'})
  assert.throws(()=>client.propose({...note,body:'我的职业是摄影师。',targetId:target.id,targetRevision:target.revision}))
  assert.equal(client.recall({query:'性格'}).length,0)
  assert.throws(()=>owner('save',{...note,projectId,title:'我的性格',scope:'project'}))
})

test('agent files are checked before saving, with no exposure through previews or the model queue',t=>{
  const {owner,client}=temp(t)
  const packet={kind:'skill',title:'合成检查文件',body:'运行前请先核查材料。'}
  for(const f of [{path:'notes.txt',content:'验证码是 000000'}, {path:'token=test.txt',content:'文本'},
    {path:'note.txt',content:'我很喜欢自然光，但这句话别放进资料库。'},
    {path:'note.txt',content:'我的性格比较慢热。'}]){
    assert.throws(()=>client.propose({...packet,files:[f]}))
  }
  assert.equal(owner('list',{status:'pending'}).count,0)
  assert.deepEqual(owner('modelJob',{since:1}),{})
})

test('encrypted archive rejects alterations and wrong passwords; restore is additive and private',t=>{
  const {owner,dir,projectId,client,decide,open}=temp(t)
  const initial=owner('save',{...data,projectId})
  const current=owner('save',{id:initial.id,revision:1,scope:'scene',body:'生活短片的自然光与构图'})
  const proposal=client.propose(note)
  const past=decide(owner('save',{...note,projectId,scope:'private'}),'archive')
  const skill=owner('save',{kind:'skill',title:'交付',body:'先核对音轨\r\n',projectId,scope:'project',files:[{path:'refs/核查.md',content:'\uFEFF第一行\r\n'}]})
  const args={file:join(dir,'第一份.coclon'),password:'fictional password for QA'}
  assert.equal(owner('backup',args).records,4)
  const backup=readFileSync(args.file)
  for(const word of ['private-canary-078',current.title,skill.body,args.password])assert.ok(!backup.includes(word))
  assert.throws(()=>owner('backup',args),/同名/)
  assert.throws(()=>owner('inspect',{...args,password:'different'}))
  const preview=owner('inspect',args)
  assert.equal(preview.records,4)
  assert.equal(preview.versions,2)
  const broken=Buffer.from(backup)
  broken[broken.length-2]^=1
  writeFileSync(args.file,broken)
  assert.throws(()=>owner('recover',{...args,confirm:true,stamp:preview.stamp}))
  writeFileSync(args.file,backup)
  assert.throws(()=>owner('recover',{...args,confirm:false,stamp:preview.stamp}))
  assert.throws(()=>owner('recover',{...args,confirm:true,stamp:'wrong-file'}))
  assert.equal(owner('state').projects.length,1)
  const restored=owner('recover',{...args,confirm:true,stamp:preview.stamp})
  const twin=open().owner
  assert.equal(twin('state').projects.length,2)
  assert.equal(twin('state').links.length,1)
  const copies=twin('list',{projectId:restored.projectId}).items
  assert.equal(copies.length,4)
  assert.ok(copies.every(r=>r.scope==='private' && ![current.id,proposal.id,past.id,skill.id].includes(r.id)))
  const clone=copies.find(r=>r.title===current.title)
  assert.equal(twin('detail',{id:clone.id}).evidence,data.evidence)
  assert.equal(twin('version',{id:clone.id,revision:1}).body,initial.body)
  assert.equal(twin('version',{id:clone.id,revision:1}).scope,'private')
  assert.equal(twin('detail',{id:copies.find(r=>r.kind==='skill').id}).files[0].content,'\uFEFF第一行\r\n')
  assert.deepEqual(client.recall({query:'短片'}).map(x=>x.id),[current.id])
  const before=twin('detail',{id:current.id})
  assert.equal(before.body,current.body)
  assert.equal(before.scope,'scene')
  assert.equal(copies.filter(r=>r.status==='pending').length,1)
  assert.equal(copies.filter(r=>r.status==='archived').length,1)
})

test('restore after a paired revision keeps one active record and its history',t=>{
  const {owner,dir,projectId,client,decide}=temp(t)
  const v=owner('save',{...note,scope:'project',projectId})
  const s=client.propose({kind:'memory',body:'修订后的正式摘要',targetId:v.id,targetRevision:1})
  decide(s,'approve',{scope:'project'})
  const args={file:join(dir,'history.coclon'),password:'synthetic data'}
  assert.equal(owner('backup',args).records,1)
  const info=owner('inspect',args)
  const x=owner('recover',{...args,stamp:info.stamp,confirm:true})
  const [restored]=owner('list',{projectId:x.projectId}).items
  assert.equal(owner('detail',{id:restored.id}).body,'修订后的正式摘要')
  assert.equal(owner('version',{id:restored.id,revision:1}).body,v.body)
  assert.equal(restored.scope,'private')
})

test('restore ignored and archived items; permanent deletion needs explicit confirmation, removes all revisions',t=>{
  const {owner,client,decide,projectId,open}=temp(t)
  const advice=client.propose(note)
  const ignored=decide(advice,'reject')
  const returned=decide(ignored,'restore')
  assert.equal(returned.status,'pending')
  const v=decide(returned,'approve',{scope:'project'})
  assert.equal(client.recall({query:'会议'})[0].id,v.id)
  assert.throws(()=>decide(v,'delete',{confirm:true}))
  const archived=decide(v,'archive')
  assert.deepEqual(client.recall({query:'会议'}),[])
  assert.throws(()=>decide(archived,'delete'))
  const back=decide(archived,'restore')
  assert.equal(back.status,'active')
  const gone=decide(decide(back,'archive'),'delete',{confirm:true})
  assert.ok(gone.deleted)
  assert.throws(()=>owner('detail',{id:v.id}))
  assert.throws(()=>owner('version',{id:v.id,revision:1}))
  assert.equal(open().owner('list',{projectId}).count,0)
})

test('quiet hours span midnight and pending is durable across restarts, preview respects forced private category',t=>{
  const {lib,open,owner,capture}=temp(t)
  const start=Date.now
  const evening=new Date(2026,11,19,22,0,0).valueOf()
  let now=evening
  Date.now=()=>now
  t.after(()=>{Date.now=start})
  owner('settings',{alerts:true,quietStart:22,quietEnd:8,showText:true})
  capture('我突然意识到，休息对自己很重要。')
  lib.close()
  const reopened=open().owner
  for(const hours of [0.1,1,2,3,9.99]) {
    now=evening+hours*3600000
    const paused=reopened('tick',{allowAlert:true})
    assert.equal(paused.pending,1)
    assert.ok(!paused.alert)
  }
  now=evening+10*3600000
  const next=reopened('tick',{allowAlert:true})
  assert.ok(next.alert)
  assert.equal(next.alert.preview,'')
  assert.equal(next.alert.title,'')
  assert.equal(next.alert.subtype,'insight')
})

test('full previews persist and include personal, long and grouped bodies without approval or disclosure to agents',t=>{
  const {lib,open,grant,owner,client}=temp(t)
  const old=Date.now
  let now=old()
  Date.now=()=>now
  t.after(()=>{Date.now=old})
  assert.equal(owner('state').settings.fullPreview,false)
  owner('settings',{showText:true,fullPreview:true})
  const text='我慢慢意识到，'+('留给自己一些空白。'.repeat(30))+'\n末尾这句也要完整。'
  const suggestion=client.propose({kind:'judgment',title:'暂停的价值',subtype:'insight',body:text,evidence:'不能显示的备注'})
  lib.close()
  const next=open(), read=next.owner, agent=next.bind(grant.token)
  assert.equal(read('state').settings.fullPreview,true)
  now+=61000
  const alert=read('tick',{allowAlert:true}).alert
  assert.equal(alert.preview,text)
  assert.equal(alert.fullPreview,true)
  assert.equal(alert.canSave,false)
  assert.ok(!JSON.stringify(alert).includes('不能显示的备注'))
  assert.equal(read('detail',suggestion).status,'pending')
  assert.deepEqual(agent.recall({query:'空白'}),[])
  const profile={kind:'judgment',title:'名字',subtype:'profile',body:'我叫小橙'}
  agent.propose(profile)
  agent.propose({...note,body:'一份分行的笔记。\n下一行。'})
  now+=61000
  const group=read('tick',{allowAlert:true}).alert
  assert.equal(group.count,2)
  assert.ok(group.preview.includes(profile.body) && group.preview.includes('一份分行的笔记。\n下一行。'))
  assert.equal(group.canSave,false)
  read('settings',{showText:false})
  assert.equal(read('settings',{showText:true}).fullPreview,false)
  agent.propose({...profile,body:'我叫小梅'})
  now+=61000
  assert.equal(read('tick',{allowAlert:true}).alert.preview,'')
})

test('a hidden or truncated preview is never used for a single-click decision',t=>{
  const {owner,client}=temp(t)
  const old=Date.now
  let now=old()
  Date.now=()=>now
  t.after(()=>{Date.now=old})
  owner('settings',{showText:true})
  let n=0
  for(const [body,canSave,when=''] of [['完整的短建议',true],['长'.repeat(190),false],['分行\n资料',false],['一条有条件的短建议',false,'仅在演示时']]) {
    client.propose({...note,title:'阶段'+n++,body,when})
    now+=61000
    assert.equal(owner('tick',{allowAlert:true}).alert.canSave,canSave)
  }
})

test('only eligible new user events can enter provider queue, model cannot change approval or original',t=>{
  const {capture,owner,client,grant,decide}=temp(t)
  const old=Date.now
  let now=old()
  Date.now=()=>now
  t.after(()=>{Date.now=old})
  capture('我更喜欢写作时先用大纲。')
  const since=++now
  now++
  client.propose(note)
  capture('我终于意识到，先停下来才能想清楚。')
  assert.deepEqual(owner('modelJob',{since}),{})
  const raw='我喜欢生活短片的自然光。'
  const p=capture(raw)
  const job=owner('modelJob',{since})
  assert.deepEqual(job,{id:p.id,revision:p.revision,body:raw})
  assert.deepEqual(owner('modelJob',{since}),{})
  const result={subtype:'taste',title:'影片中的光',scenes:['视频创作'],scope:'project',status:'active',body:'不能采纳',token:'no'}
  assert.equal(owner('modelApply',{...job,result}).applied,true)
  const detail=owner('detail',p)
  assert.equal(detail.status,'pending')
  assert.equal(detail.scope,'private')
  assert.equal(detail.body,raw)
  assert.equal(detail.title,result.title)
  assert.equal(detail.modelAssisted,true)
  assert.throws(()=>decide(p,'approve',{scope:'private'}),{statusCode:409})
  const other=capture('以后发邮件时优先说明需要对方完成的动作。')
  const task=owner('modelJob',{since})
  assert.equal(task.id,other.id)
  owner('open',other)
  assert.equal(owner('modelApply',{...task,result}).applied,false)
  capture('我更喜欢纪录片保留大段现场声。')
  const pending=owner('modelJob',{since})
  assert.ok(pending.id)
  owner('revoke',{id:grant.id})
  assert.equal(owner('modelApply',{...pending,result}).applied,false)
})

test('model boundaries reject paths, credentials, unsafe metadata and forced-privacy downgrades',()=>{
  const answer={subtype:'note',title:'标题',scenes:[]}
  for(const text of ['我更喜欢自然光，请勿入库。','我的密码是不可分享的','位置是 D:\\项目\\个人笔记','密钥是假的','api_key=test','a'.repeat(16001)]) {
    assert.equal(modelAllowed(text),false)
    assert.throws(()=>annotation(text,answer))
  }
  const biography='我的职业是独立插画师。'
  assert.equal(modelAllowed(biography,true),false)
  assert.equal(annotation(biography,answer).subtype,'profile')
  assert.throws(()=>annotation('我喜欢自然光。',{...answer,title:'<script>'}))
  assert.throws(()=>annotation('我喜欢自然光。',{...answer,scenes:['不可,拆分']}))
  assert.throws(()=>annotation('我喜欢自然光。',{...answer,subtype:'constructor'}))
  assert.throws(()=>annotation('我喜欢自然光。',{...answer,scenes:new Array(5).fill('场景')}))
})

test('API and hook refuse sensitive and explicit do-not-record prompts before storage',t=>{
  const {owner,client}=temp(t)
  for(const body of ['我偏好短标题，请勿入库。','记住密码为 foo。','我喜欢蓝色，但是别再保存我说过的话。','请记住，我的邮箱是 me@demo.invalid。','我偏爱墨绿，别存。']){
    assert.equal(fromPrompt(body),null,body)
    assert.throws(()=>client.propose({...note,body}))
  }
  assert.equal(owner('list',{}).count,0)
})

test('Codex merge rejects invalid files and avoids overwriting subsequent edits on removal',t=>{
  const {dir,grant}=temp(t)
  const config=configuration(dir,grant)
  const root=join(dir,'fake-profile')
  mkdirSync(root)
  const settings=join(root,'config.toml'), hooks=join(root,'hooks.json')
  writeFileSync(settings,'[bad\n')
  assert.throws(()=>installCodex(root,config))
  assert.equal(readFileSync(settings,'utf8'),'[bad\n')
  assert.ok(!existsSync(hooks))
  const prior='[model]\r\nfoo="保持原样"\r\n'
  writeFileSync(settings,prior)
  for(const source of ['[]','{bad}','{"hooks":true}','{"a":1,"a":2}','{"invalid":9007199254740993}']){
    writeFileSync(hooks,source)
    assert.throws(()=>installCodex(root,config))
    assert.equal(readFileSync(settings,'utf8'),prior)
    assert.equal(readFileSync(hooks,'utf8'),source)
  }
  writeFileSync(hooks,'{"extra":"保留"}')
  const receipt=installCodex(root,config)
  const next=readFileSync(settings,'utf8')
  assert.ok(next.startsWith(prior))
  assert.throws(()=>installCodex(root,config))
  writeFileSync(settings,next.replace('command =','command  ='))
  assert.throws(()=>detachCodex(root,receipt))
  writeFileSync(settings,next+'[other]\r\nkey = 42\r\n')
  detachCodex(root,receipt)
  assert.equal(readFileSync(settings,'utf8'),prior+'[other]\r\nkey = 42\r\n')
  assert.equal(JSON.parse(readFileSync(hooks,'utf8')).extra,'保留')
})

test('custom scene needs an explicit match; stale private items cannot be addressed by ID',t=>{
  const {owner,projectId,lib}=temp(t)
  const other=owner('project',{name:'另一个项目'})
  const link=owner('connect',{projectId:other.id,name:'场景读取',canRead:true,scenes:['园艺']})
  const item=owner('save',{...note,scope:'scene',scenes:['园艺'],projectId,body:'修剪枝叶的具体时间'})
  const reader=lib.bind(link.token)
  assert.deepEqual(reader.recall({query:'修剪枝叶'}),[])
  assert.equal(reader.recall({query:'修剪枝叶',scene:'园艺'})[0].id,item.id)
  assert.equal(reader.recall({query:'园艺 修剪枝叶'})[0].id,item.id)
  assert.deepEqual(reader.recall({query:'代码 修剪枝叶'}),[])
  owner('save',{id:item.id,revision:1,scope:'private'})
  assert.deepEqual(reader.recall({query:'修剪枝叶',scene:'园艺'}),[])
})

// A submission, a model request and a Stop event have different clocks.
// Keep all three distinct so tests exercise the actual reminder deadlines.
function pendingModel(t) {
  const original=Date.now
  const submitted=new Date(2026,11,20,12).valueOf()
  let now=submitted
  Date.now=()=>now
  t.after(()=>{Date.now=original})
  const fixture=temp(t)
  const {owner,lib,grant,dir,capture}=fixture
  const proposal=capture('以后剪辑短片时，我偏好自然的现场声。')
  const since=submitted-1
  const started=submitted+500
  now=started
  const job=owner('modelJob',{since})
  assert.equal(job.id,proposal.id)
  const ref={id:job.id,revision:job.revision}
  const result={title:'保留自然的现场声',subtype:'taste',scenes:['视频创作']}
  const apply=()=>owner('modelApply',{...ref,result}).applied
  const finish=()=>owner('modelFinish',ref)
  const stop=()=>{
    now=started+100
    lib.capture(grant.hookToken,{cwd:dir,hook_event_name:'Stop',session_id:'abc'})
  }
  const tickAt=timestamp=>{
    now=timestamp
    return owner('tick',{allowAlert:true}).alert
  }
  return {...fixture,submitted,started,since,ref,result,apply,finish,stop,tickAt}
}

test('Stop waits for in-flight classification and a due reminder is released as soon as it succeeds',t=>{
  const {started,ref,result,apply,stop,tickAt,owner}=pendingModel(t)
  stop()
  assert.ok(!tickAt(started+1300))
  assert.ok(!tickAt(started+11999))
  assert.equal(apply(),true)
  const alert=tickAt(started+11999)
  assert.equal(alert.id,ref.id)
  assert.equal(alert.revision,ref.revision+1)
  assert.equal(owner('detail',ref).title,result.title)
})

test('12 seconds after request start a due reminder can show and a late model reply is discarded',t=>{
  const {started,ref,apply,stop,tickAt,owner}=pendingModel(t)
  const before=owner('detail',ref)
  stop()
  assert.ok(!tickAt(started+11999))
  const alert=tickAt(started+12000)
  assert.equal(alert.id,ref.id)
  assert.equal(alert.revision,ref.revision)
  assert.equal(apply(),false)
  const after=owner('detail',ref)
  assert.equal(after.title,before.title)
  assert.equal(after.revision,before.revision)
  assert.equal(after.status,'pending')
})

test('finishing a failed model request releases the due reminder without accepting or retrying the job',t=>{
  const {started,since,ref,finish,apply,stop,tickAt,owner}=pendingModel(t)
  stop()
  assert.ok(!tickAt(started+1500))
  finish()
  assert.deepEqual(owner('modelJob',{since}),{})
  assert.equal(apply(),false)
  const alert=tickAt(started+1500)
  assert.equal(alert.id,ref.id)
  assert.equal(alert.revision,ref.revision)
})

test('without Stop a finished model request preserves the 45 second reminder fallback from submission',t=>{
  const {submitted,ref,finish,tickAt}=pendingModel(t)
  finish()
  assert.ok(!tickAt(submitted+44999))
  assert.equal(tickAt(submitted+45000).id,ref.id)
})

test('showing a different due suggestion does not consume a pending model reminder',t=>{
  const {started,ref,client,apply,stop,tickAt}=pendingModel(t)
  const other=client.propose(note)
  stop()
  const first=tickAt(started+2500)
  assert.equal(first.count,1)
  assert.equal(first.id,other.id)
  assert.equal(apply(),true)
  assert.equal(tickAt(started+2500+60000).id,ref.id)
})

test('model titles follow owner edits so deleted words are not shared through the title',t=>{
  const {owner,client,decide,apply,ref,result}=pendingModel(t)
  assert.equal(apply(),true)
  const value=owner('open',ref)
  assert.equal(value.title,result.title)
  assert.equal(value.titleDerived,true)
  const body='短片转场保留轻微环境音。'
  const saved=decide(value,'approve',{scope:'project',changes:{title:value.title,body}})
  assert.equal(saved.title,body)
  const shared=client.recall({query:'环境音'})
  assert.equal(shared.length,1)
  assert.equal(shared[0].title,body)
  assert.ok(!JSON.stringify(shared).includes('现场声'))
  assert.deepEqual(client.recall({query:'现场声'}),[])
})

test('a title written by the owner during model review survives later body edits',t=>{
  const {owner,client,decide,apply,ref}=pendingModel(t)
  assert.equal(apply(),true)
  const value=owner('open',ref)
  const title='我的短片混音要点'
  const saved=decide(value,'approve',{scope:'project',changes:{title,body:'短片保留环境音。'}})
  assert.equal(saved.title,title)
  assert.ok(!owner('open',saved).titleDerived)
  const next=owner('save',{id:saved.id,revision:saved.revision,scope:'project',body:'短片保留轻微环境音。'})
  assert.equal(next.title,title)
  assert.equal(client.recall({query:'环境音'})[0].title,title)
})
