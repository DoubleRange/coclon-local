import { mkdtempSync,rmSync,writeFileSync,mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../lib/library.mjs'

const home=mkdtempSync(join(tmpdir(),'可可龙 benchmark-'))
const store=createLibrary(home)
const {owner}=store
const n=1000
const count=48
const ms=()=>performance.now()
const percentile=(data,p)=>{
  const ordered=data.toSorted((a,b)=>a-b)
  return Math.round(ordered[Math.ceil(data.length*p)-1]*100)/100
}
function measure(times,fn) {
  const durations=[]
  for(let i=0;i<times;i++){
    const start=ms()
    fn(i)
    durations.push(ms()-start)
  }
  return {n:durations.length,p50:percentile(durations,.50),p95:percentile(durations,.95),max:percentile(durations,1)}
}
try {
  const projectId=owner('state').settings.lastProject
  const records=[
    ['judgment','taste','视频创作','短片转场','短片优先现场声，减少多余音效。'],
    ['memory','note','产品设计','访谈前的准备','访谈前向参与者介绍调研目的，询问是否方便录音。'],
    ['memory','reference','学术研究','参考书目','对照原始论文和作者所引用的来源，避免重复引用。'],
    ['skill','method','软件开发','代码提交','提交前先对照变更范围，再核对依赖，最后运行测试用例。'],
    ['judgment','insight','','个人感悟','我意识到，倾听有时比马上回应更有意义。'],
  ]
  const grant=owner('connect',{name:'性能测试客户端',canRead:true,canPropose:true,projectId,scenes:['视频创作']})
  const agent=store.bind(grant.token)
  const start=ms()
  for(let i=0;i<n;i++){
    const [kind,subtype,scene,title,body]=records[i%records.length]
    owner('save',{title:title+' '+i,body:body.repeat(5),kind,subtype,scope:!scene?'private':i%3===1?'private':i%3===2&&scene==='视频创作'?'scene':'project',
      projectId,scenes:scene?[scene]:[],evidence:'独立的合成样本 '+i})
  }
  const insertMs=Math.round(ms()-start)
  const list=measure(count,()=>{const page=owner('list',{status:'active'});if(page.count!==1000)throw new Error('incomplete list')})
  const search=measure(count,i=>{
    const page=owner('list',{status:'active',query:records[i%records.length][3]})
    if(page.count<200)throw new Error('incomplete search')
  })
  const projectSearch=measure(count,i=>{
    const [kind,subtype,scene,title]=records[i%records.length]
    const page=owner('list',{status:'active',query:title,kind,subtype,scene,...(scene?{projectId}:{personalOnly:true})})
    if(page.count!==200)throw new Error('incomplete intersection')
  })
  const recall=measure(count,i=>{
    const [, , scene,title]=records[i%4]
    if(!agent.recall({query:title,scene}).length)throw new Error('incomplete agent recall')
  })
  const proposal=measure(count,i=>{
    const [kind,subtype,scene,title,body]=records[i%records.length]
    const result=agent.propose({title:title+' 建议 '+i,kind,subtype,body:body.repeat(3),scenes:scene?[scene]:[]})
    if(result.status!=='pending')throw new Error('not a proposal')
  })
  const report={runtime:process.version,n,units:'ms',insertMs,list,search,projectSearch,recall,proposal}
  mkdirSync('.local/check',{recursive:true})
  writeFileSync('.local/check/benchmark.json',JSON.stringify(report,null,2))
  console.log(report)
  if(list.p95>=300 || search.p95>=300 || proposal.p95>=500)process.exitCode=1
}finally{
  store.close()
  rmSync(home,{recursive:true,force:true,maxRetries:4})
}
