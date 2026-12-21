import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createLibrary} from '../lib/library.mjs'
import {detectClients} from '../lib/detect.mjs'
import {routeProject} from '../lib/routing.mjs'

function temp(t,close) {
  const dir=mkdtempSync(join(tmpdir(),'coclon-auto-'))
  t.after(()=>{close?.();rmSync(dir,{force:true,recursive:true,maxRetries:3})})
  return dir
}

test('discovery is read-only, distinguishes profiles, rescans and never launches a client',t=>{
  const dir=temp(t)
  const env=process.env
  process.env={...env,COCLON_ISOLATED:'1'}
  t.after(()=>{process.env=env})
  assert.equal(detectClients(dir).length,5)
  assert.ok(detectClients(dir).every(c=>c.status==='missing'))
  assert.deepEqual(readdirSync(dir),[])
  const put=(where,name,data)=>{
    const path=join(dir,where)
    mkdirSync(path,{recursive:true})
    writeFileSync(join(path,name),data)
  }
  put('test-bin','claude.cmd','echo running > should-never-start')
  put('test-bin','cursor.exe','not executable')
  put('test-bin','codex.cmd','not executable')
  put('test-hermes','config.yaml','this is not valid YAML: {')
  put('test-dsh','cordis.patch.yml','private-canary')
  const results=detectClients(dir)
  assert.deepEqual(results.map(c=>c.status),['application','application','application','profile','profile'])
  assert.ok(!JSON.stringify(results).includes(dir))
  assert.ok(!JSON.stringify(results).includes('canary'))
  put('test-bin','dsh.ps1','not executable')
  assert.equal(detectClients(dir).at(-1).status,'application')
})

function setup(t){
  const dir=temp(t,()=>lib.close()),lib=createLibrary(dir)
  const owner=lib.owner
  const inbox=owner('state').projects[0].id
  const film=owner('project',{name:'海岸短片'}).id
  const paper=owner('project',{name:'经济学论文'}).id
  const connect=(name,extra={})=>owner('connect',{automatic:true,name,canRead:true,canPropose:true,...extra})
  const writer=connect('A',{folder:dir,client:'cursor'}),reader=connect('B',{canPropose:false})
  const capture=(folder,prompt)=>{
    const cwd=join(dir,folder)
    mkdirSync(cwd,{recursive:true})
    const p=lib.capture(writer.hookToken,{hook_event_name:'UserPromptSubmit',prompt,session_id:'test',cwd})
    assert.ok(p)
    return owner('detail',p)
  }
  const approve=(v,extra={})=>owner('decide',{id:v.id,revision:v.revision,action:'approve',scope:'agents',...extra})
  return {dir,owner,lib,writer,reader,inbox,film,paper,connect,capture,approve}
}

test('one automatic agent routes separate workspaces, no project grant, review can correct and undo the project',t=>{
  const {owner,capture,film,paper,approve,writer,lib,reader}=setup(t)
  assert.equal(writer.projectId,'')
  assert.ok(owner('state').links.every(l=>l.automatic&&!l.projectId))
  assert.equal(owner('connect',{name:'Default',canPropose:true}).automatic,true)
  const fixed=owner('connect',{projectId:film,name:'fixed',canRead:true})
  const phrase='以后剪辑短片时，我偏好自然的现场声。'
  const a=capture('海岸短片',phrase)
  const b=capture('经济学论文',phrase)
  assert.equal(a.projectId,film)
  assert.equal(b.projectId,paper)
  assert.equal(a.projectReason,'folder')
  assert.equal(b.autoProject,true)
  const approved=approve(b,{projectId:film,scope:'project'})
  assert.equal(approved.projectId,film)
  assert.equal(owner('list',{status:'active',projectId:film}).count,1)
  assert.equal(owner('list',{status:'active',projectId:paper}).count,0)
  assert.equal(lib.bind(fixed.token).recall({query:'现场声'}).length,1)
  assert.deepEqual(lib.bind(reader.token).recall({query:'现场声'}),[])
  const undone=owner('decide',{id:b.id,revision:approved.revision,action:'undo'})
  assert.equal(undone.projectId,paper)
  assert.equal(owner('list',{status:'pending',projectId:paper}).count,1)
  assert.deepEqual(lib.bind(fixed.token).recall({query:'现场声'}),[])
})

test('model suggests a project, project names and paths stay local, scopes are not inferred',t=>{
  const {owner,capture,film,paper,inbox,approve,lib,reader}=setup(t)
  const since=Date.now()-1000
  const row=capture('','以后开会时我偏好先听结论。')
  assert.equal(row.projectId,inbox)
  const job=owner('modelJob',{since})
  assert.deepEqual(Object.keys(job).sort(),['autoProject','body','id','revision'])
  const result={subtype:'preference',scenes:['工作沟通'],title:'汇报顺序',project:'经济学论文',scope:'agents',readers:['forged']}
  assert.equal(owner('modelApply',{...job,result}).applied,true)
  const draft=owner('open',row)
  assert.equal(draft.projectId,paper)
  assert.equal(draft.scope,'private')
  assert.equal(draft.projectReason,'model')
  assert.ok(!draft.readers)
  assert.deepEqual(lib.bind(reader.token).recall({query:'结论'}),[])
  const auto=approve(draft,{projectId:film})
  assert.equal(auto.projectId,film)
  assert.equal(owner('detail',auto).projectId,film)
  const protectedRow=capture('海岸短片','我喜欢写作时先列提纲。')
  const next=owner('modelJob',{since})
  assert.equal(owner('modelApply',{...next,result}).applied,true)
  assert.equal(owner('detail',protectedRow).projectId,film)
})

test('project model can disambiguate the target of a task and cannot turn a preference into a skill',t=>{
  const {owner,capture,paper}=setup(t)
  const since=Date.now()-5000
  const row=capture('海岸短片','记住以后整理「经济学论文」项目时，将参考文献的摘要翻译成中文附上。')
  const job=owner('modelJob',{since,id:row.id})
  const result={subtype:'method',scenes:['学术研究'],title:'论文摘要',project:'经济学论文'}
  assert.equal(owner('modelApply',{...job,result}).applied,true)
  const draft=owner('detail',row)
  assert.equal(draft.projectId,paper)
  assert.equal(draft.projectReason,'model')
  assert.equal(draft.subtype,'preference')
  assert.equal(draft.scope,'private')
  const another=capture('','记住以后整理岛屿调查项目的文献时都要注明出处。')
  const next=owner('modelJob',{since,id:another.id})
  owner('modelApply',{...next,result:{...result,subtype:'decision',project:'岛屿调查项目'}})
  const reviewed=owner('detail',another)
  assert.equal(reviewed.suggestedProject,'岛屿调查')
  assert.equal(reviewed.subtype,'preference')
})

test('an explicit project survives missing model fields without turning generic nouns into projects',t=>{
  const {owner,capture,inbox}=setup(t)
  const since=Date.now()-5000
  const row=capture('','记住以后跟进晨星调研项目的论文时都要列出数据来源。')
  assert.equal(row.suggestedProject,'晨星调研')
  const job=owner('modelJob',{since,id:row.id})
  owner('modelApply',{...job,result:{subtype:'preference',scenes:[],title:'数据来源',project:''}})
  const draft=owner('detail',row)
  assert.equal(draft.suggestedProject,'晨星调研')
  assert.deepEqual(draft.scenes,['学术研究'])
  assert.equal(draft.projectId,inbox)
  for(const name of ['不同','每个','这两个','我们负责的','甲方和乙方','其他','某个']){
    const route=routeProject([],inbox,{body:'以后参与'+name+'项目时请留底稿。'})
    assert.equal(route.reason,'inbox')
  }
})

test('new projects require owner confirmation and ambiguous evidence never silently chooses the last project',t=>{
  const {owner,capture,inbox,approve}=setup(t)
  const count=owner('state').projects.length
  const row=capture('孤岛计划','我更喜欢为短片保留一些留白。')
  assert.equal(row.suggestedProject,'孤岛计划')
  assert.equal(owner('state').projects.length,count)
  const saved=approve(row,{projectId:'@new',scope:'private'})
  assert.equal(owner('state').projects.find(p=>p.id===saved.projectId).name,'孤岛计划')
  const amb=capture('','我喜欢在海岸短片和经济学论文中使用统一字体。')
  assert.equal(amb.projectReason,'ambiguous')
  assert.equal(amb.projectId,inbox)
  assert.throws(()=>approve(amb,{projectId:'@new'}))
  const person=capture('孤岛计划','我慢慢意识到，允许停顿会给彼此更多思考空间。')
  assert.ok(!person.autoProject)
  assert.throws(()=>approve(person))
  const malicious=routeProject([],inbox,{body:'项目报告',hint:'../private'})
  assert.equal(malicious.reason,'inbox')
})

test('new clients receive no historical grant, including direct skill reads, revisions and edited approvals',t=>{
  const {owner,film,lib,connect,writer,reader,approve}=setup(t)
  const a=lib.bind(writer.token),b=lib.bind(reader.token)
  const old=owner('connect',{projectId:film,name:'Old',canRead:true,canPropose:true})
  const legacy=lib.bind(old.token)
  const skill={kind:'skill',title:'海岸短片',body:'流程是先看分镜再核对转场。'}
  const p=a.propose(skill)
  assert.equal(owner('detail',p).projectId,film)
  assert.deepEqual(b.listSkills(),[])
  const v=approve(p)
  assert.equal(b.readSkill({id:v.id}).content,skill.body)
  assert.equal(b.readSkill({id:v.id}).projectId,'agents')
  assert.equal(b.recall({query:'分镜'})[0].projectId,'agents')
  const later=lib.bind(connect('Later').token)
  for(const denied of [later,legacy]){
    assert.deepEqual(denied.listSkills(),[])
    assert.throws(()=>denied.readSkill({id:v.id}))
    assert.throws(()=>denied.propose({...skill,targetId:v.id,targetRevision:v.revision}))
  }
  const edited=owner('save',{id:v.id,revision:v.revision,body:'核对转场。',scope:'agents'})
  assert.deepEqual(later.listSkills(),[])
  assert.equal(b.readSkill({id:v.id}).content,'核对转场。')
  const change=a.propose({...skill,targetId:v.id,targetRevision:edited.revision})
  approve(change)
  assert.deepEqual(later.listSkills(),[])
  assert.equal(b.readSkill({id:v.id}).content,skill.body)
  owner('revoke',{id:reader.id})
  assert.throws(()=>b.listSkills())
  assert.deepEqual(lib.bind(connect('B').token).listSkills(),[])
})
