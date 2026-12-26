// Offline, no live account. Run with Node.js 22.13 or later in the checkout.
import {sceneChoices} from '../lib/decisions.mjs'
import {createLibrary} from '../lib/library.mjs'
import {desktopRecent} from '../lib/recent.mjs'
import {mkdtempSync,mkdirSync,appendFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'

process.env.COCLON_ISOLATED='1'
const originalNow=Date.now
let current=originalNow()
Date.now=()=>current
function run(){
 const root=mkdtempSync(join(tmpdir(),'coclon-review-')), home=join(root,'Library')
 const day=new Date(current), m=String(day.getMonth()+1).padStart(2,'0'),d=String(day.getDate()).padStart(2,'0')
 const testDir=join(home,'test-client','sessions',String(day.getFullYear()),m,d)
 mkdirSync(testDir,{recursive:true})
 const file=join(testDir,'rollout-review.jsonl')
 const lib=createLibrary(home), owner=lib.owner, since=current-2, recent=desktopRecent(home,lib)
 const items=[]
 const job=()=>owner('decisionInput',{since})
 const quit=j=>owner('finishOrganization',{id:j.id})
 function feed(type,payload){appendFileSync(file,JSON.stringify({timestamp:new Date(current).toISOString(),type,payload})+'\n')}
 function send(message,dual=false){
   current+=30
   const turn_id=randomUUID()
   feed('event_msg',{type:'task_started',turn_id})
   feed('event_msg',{type:'user_message',message,turn_id})
   if(dual)feed('event_msg',{type:'item_completed',turn_id,item:{type:'UserMessage',content:[{type:'text',text:message}]}})
   return recent.read().input
 }
 function accept(patch={}){
   const j=job()
   if(!j.id)throw Error('Fixture did not reach the local queue')
   const decision={model:'decision-model',answers:{retain:{type:'choice',choice:'keep',confidence:0.95,probabilities:{keep:0.96,skip:0.02,uncertain:0.02}}}}
   const selected=owner('decisionResult',{id:j.id,result:decision})
   if(!selected.id)throw Error('Simulated decision failed')
   return owner('finishOrganization',{id:j.id,result:{subtype:'preference',title:'检索规则',scenes:['论文检索'],...patch}})
 }
 function record(label,expected,actual){
   items.push({label,expected,actual,pass:JSON.stringify(expected)===JSON.stringify(actual)})
 }
 const count=()=>{let n=0;while(n<=30){const j=job();if(!j.id)break;n++;quit(j)}return n}
 try{
   owner('judgeMode',{since});recent.enable(true)
   feed('session_meta',{source:'cli',cwd:root})
   for(const s of ['不要记录我的信息。','别上传这段话。','请记住我的手机号是 13912345678。','这段话不要外发。','不要发到云端。','这份材料只在本地处理就好。','不要把这条发给模型。','仅保存在本地，请不要传给第三方，我叫小橙。']){
     send(s);record(s,0,count())
   }
   owner('settings',{pausedUntil:current+3600000})
   send('暂停时用户写了一句。')
   record('仅静音时保持原有决策',1,count())
   owner('settings',{pausedUntil:0})
   send('等一下，我想换一条偏好。')
   recent.pause(owner('pauseCapture',{paused:true}).paused)
   record('暂停清除预览','',recent.read().input||'')
   send('暂停期间我发了一条，恢复时不得补读。')
   record('暂停期间没有待发任务',0,count())
   recent.pause(owner('pauseCapture',{paused:false}).paused)
   record('恢复后不补录',0,count())
   const phrase='以后检索论文只看近五年，此外，经典理论文章不受年份限制。'
   const got=send(phrase)
   record('上一条能看到完整原句',phrase,got)
   const p=accept()
   const waiting=owner('detail',p)
   record('提议正文保留例外',phrase,waiting.body)
   record('本人依据保留例外',phrase,waiting.evidence)
   record('未确认前生效条数',0,owner('list',{status:'active'}).count)
   owner('decide',{id:p.id,action:'approve',revision:1,scope:'private'})
   send('以后检索论文只看近五年，此外，经典理论文章也不能破例。')
   const next=accept()
   record('修改例外后应形成待审核建议','pending',owner('detail',next).status)
   send('我改主意了，以后检索论文不再限制年份。')
   const change=accept()
   record('反向要求关联旧条目',true,owner('detail',change).targetId===p.id)
   owner('decide',{id:change.id,action:'approve',revision:1,scope:'private'})
   record('修正后同一场景有效规则数',1,owner('list',{status:'active',scene:'论文检索'}).count)
   send('请记住我叫小橙。')
   const personal=accept({title:'姓名',subtype:'profile',scenes:[]})
   record('个人条目保持私有','private',owner('detail',personal).scope)
   owner('decide',{id:personal.id,action:'reject',revision:1})
   record('忽略后能否在归档中恢复','archived',owner('detail',personal).status)
   send('请记住我叫小橙。')
   record('忽略后再次明确请求能重新审核','pending',owner('detail',accept({title:'姓名',subtype:'profile',scenes:[]})).status)
   const scene={name:'顶刊文献初筛',title:'筛选文献时的期刊门槛',preview:'研究需以顶级刊物为主'}
   record('同义任务能否召回已有场景',['顶刊文献初筛'],sceneChoices([scene],'今后帮我找论文，只挑最近三年发表在一流学术杂志上的成果。'))
   send('请记住我写报告时要先写结论。',true)
   record('同一回合两种格式应仅决策一次',1,count())
   send('我偏好白色背景。')
   recent.clear(recent.read().id)
   record('清除预览后仍在排队的数量（期望可撤回）',0,count())
   current+=100000
   send('休眠唤醒后第一条，记住我喜欢极简排版。')
   record('模拟休眠 100 秒后首句先于轮询到达',1,count())
   send('唤醒后第二句，记住我喜欢极简排版。')
   record('完成续约后第二句',1,count())
   for(let i=0;i<24;i++)send('测试待处理消息第'+i+'条。')
   record('24 条连续输入可见的队列数',24,count())
   return items
 }finally{
   recent.close();lib.close()
   rmSync(root,{force:true,recursive:true,maxRetries:3})
   Date.now=originalNow
 }
}
const report=run()
console.log(JSON.stringify(report,null,2))
if(report.some(item=>!item.pass))process.exitCode=1