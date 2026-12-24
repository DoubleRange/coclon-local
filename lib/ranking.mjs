// The ranker runs offline as a child of the owner bridge. It has no socket,
// provider settings, application keys, or access to the owner command protocol.
import {existsSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline'
import {guessScene} from './classify.mjs'

export function localWorker(base){
  const python=join(base,'venv','Scripts','python.exe')
  const script=fileURLToPath(new URL('rank.py',import.meta.url))
  let child,waiting,idle,failed=false
  const installed=()=>[python,join(base,'model_int8.onnx'),join(base,'tokenizer.json')].every(p=>existsSync(p))
  function stop(){
    clearTimeout(idle)
    const proc=child
    child=null
    if(proc)proc.kill()
    if(waiting){clearTimeout(waiting.timeout);waiting.reject(new Error('local ranking unavailable'));waiting=null}
  }
  function start(){
    const env={}
    for(const k of ['SystemRoot','WINDIR','TEMP','TMP','SystemDrive','NUMBER_OF_PROCESSORS'])
      if(process.env[k])env[k]=process.env[k]
    env.PATH=join(env.SystemRoot||'C:\\Windows','System32')
    const proc=spawn(python,['-I','-B','-u',script,base],{env,windowsHide:true,cwd:dirname(python),stdio:['pipe','pipe','ignore']})
    child=proc
    const fail=()=>{if(proc===child){failed=true;stop()}}
    proc.once('error',fail);proc.once('exit',fail);proc.stdin.on('error',fail)
    createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
      if(proc!==child||!waiting)return
      try{
        const scores=JSON.parse(line)
        if(!Array.isArray(scores)||scores.length!==waiting.size||!scores.every(Number.isFinite))return fail()
        clearTimeout(waiting.timeout);waiting.resolve(scores);waiting=null
        idle=setTimeout(stop,180000);idle.unref()
      }catch{fail()}
    })
  }
  function warm(){
    if(child || failed || !installed())return
    start()
    idle=setTimeout(stop,180000);idle.unref()
  }
  return {stop,warm,get available(){return !failed && installed()},get failed(){return failed},
    score(pairs){
      if(waiting || failed || !installed())throw new Error('ranker not ready')
      clearTimeout(idle)
      if(!child)start()
      return new Promise((resolve,reject)=>{
        waiting={resolve,reject,size:pairs.length,timeout:setTimeout(()=>{failed=true;stop()},15000)}
        child.stdin.write(JSON.stringify(pairs)+'\n')
      })
    }}
}

// Logits measure relevance, never a calibrated probability of user intent.
// Explicit requests, self-descriptions, and reflections keep their local path.
export async function rankSingles(items,score){
  if(!items.length)return []
  if(items.length>16){
    const result=[]
    for(let i=0;i<items.length;i+=16)result.push(...await rankSingles(items.slice(i,i+16),score))
    return result
  }
  const pairs=items.flatMap(({body})=>[['用户有哪些长期偏好和习惯？',body],['需要提醒完成的待办事项、查询进度或临时安排',body]])
  const values=await score(pairs)
  return items.map(({id,body},i)=>{
    const [durable,task]=values.slice(i*2,i*2+2)
    const standing=/一律|每次|以后|今后|习惯|偏好|始终|优先|一贯|默认|偏爱|更喜欢|尽量|通常|长期/.test(body)
    const tentative=/再想想|说不清|还没想好|到时候|不确定|下次.{0,12}(提醒我|发给我|记得带)|什么时候|排期/.test(body)
    const useful=!tentative && (standing || (durable>-1.9 && durable>task))
    return {id,priority:useful?Math.min(95,Math.max(55,Math.round(75+4*(durable-task)))):0}
  })
}

const operations=/解压|打开目录|复制到|复制.{0,10}到|移动.{0,10}到|双击|安装依赖|执行脚本|运行命令|找到里面|点击进入|然后点|下一步/
const colors=/[红黄蓝绿橙紫黑白灰粉棕]色/g
function consistent(lines){
  if(lines.some(s=>/预订|订票|预定|订餐|订酒店|明天|今晚|下周[一二三四五六日]|今天下午|发给我|跟进进度/.test(s)))return false
  if(lines.filter(s=>operations.test(s)).length>=2)return false
  const swatches=lines.map(s=>s.match(colors)||[])
  if(swatches.every(a=>a.length===1) && new Set(swatches.flat()).size>1)return false
  if(lines.some(s=>/全部展开|全部显示|平铺所有/.test(s)) && lines.some(s=>/隐藏|藏起来|折叠|收起/.test(s)))return false
  const scenes=lines.map(guessScene).filter(Boolean)
  return new Set(scenes).size<=1
}

// Compare both directions. Require a cohesive triangle including the latest
// input. Return only the strongest three, leaving unrelated turns on-device.
export async function rankTurns(lines,score){
  const end=lines.length-1, pairs=[],edges=[]
  for(let i=0;i<end;i++)for(let j=i+1;j<=end;j++){
    edges.push([i,j]);pairs.push([lines[j],lines[i]],[lines[i],lines[j]])
  }
  const v=await score(pairs),sim={}
  edges.forEach(([i,j],k)=>{sim[[i,j]]=(v[2*k]+v[2*k+1])/2})
  let best=null
  for(let i=0;i<end;i++)for(let j=i+1;j<end;j++){
    const indices=[i,j,end],triple=indices.map(n=>lines[n])
    const scores=[sim[[i,j]],sim[[i,end]],sim[[j,end]]]
    const mean=scores.reduce((a,b)=>a+b,0)/3
    if(mean< -0.26 || Math.min(...scores)< -0.72 || !consistent(triple))continue
    if(!best || mean>best.mean)best={indices,mean}
  }
  return best?.indices??[]
}

export function reminderEngine(home,owner){
  const worker=localWorker(join(dirname(home),'Ranker'))
  let warmed=false
  // The local worker may find a synonymous name even when the user and
  // the saved label have no adjacent characters in common. It never picks
  // the final scene. The provider sees at most eight names and no examples.
  async function related(body,names){
    if(!worker.available || names.length>=8)return names
    const rest=owner('scenePool',{body}).filter(name=>!names.includes(name)).slice(0,32)
    if(!rest.length)return names
    try{
      const scores=await worker.score(rest.map(name=>[name,body.slice(0,1200)]))
      const hits=rest.map((name,i)=>({name,score:scores[i]})).filter(v=>v.score>=-0.72).sort((a,b)=>b.score-a.score)
      return [...names,...hits.map(x=>x.name)].slice(0,8)
    }catch{return names}
  }
  return {stop:worker.stop,related,async poll({allowAlert,since,multi,confirmDelivery}){
    let ranks=[]
    const enabled=worker.available
    if(enabled){
      if(multi && !warmed){worker.warm();warmed=true}
      const input=owner('rankInputs',{allowAlert})
      try{
        ranks=await rankSingles(input.items,worker.score)
        if(multi){
          const job=owner('semanticJob',{since,local:true})
          if(job.id){
            let indices=[]
            try{indices=await rankTurns(job.turns,worker.score)}
            finally{owner('semanticHold',{id:job.id,indices})}
          }
        }
      }catch{
        worker.stop()
        return {...owner('tick',{allowAlert,since,confirmDelivery}),ranker:'error'}
      }
    }
    const result=owner('tick',{allowAlert,ranks,ranked:worker.available,since,confirmDelivery})
    return {...result,ranker:worker.failed?'error':worker.available?'ready':'missing'}
  }}
}
