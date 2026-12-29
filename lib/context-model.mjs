// Optional offline sentence similarity, not a grant or a retention decision.
// Callers provide only material already authorized for this reader and must
// recheck the current grant and revision after awaiting a result.
import {existsSync} from 'node:fs'
import {join,dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

const worker=fileURLToPath(new URL('context_model.py',import.meta.url))
const short=text=>text.slice(0,512).toWellFormed()

export function contextModel(base){
  base=resolve(base)
  const python=join(base,'venv','Scripts','python.exe')
  const files=[python,worker,join(base,'tokenizer.json'),join(base,'model_quint8_avx2.onnx')]
  let child,pending,idle,failed=false
  const available=()=>!failed && files.every(path=>existsSync(path))

  function stop(){
    clearTimeout(idle)
    const prev=child
    child=null
    if(prev)prev.kill()
    if(pending){
      clearTimeout(pending.timer)
      pending.resolve(null)
      pending=null
    }
  }

  function start(){
    const env={}
    for(const key of ['SystemRoot','WINDIR','SystemDrive','TEMP','TMP','NUMBER_OF_PROCESSORS']){
      if(process.env[key])env[key]=process.env[key]
    }
    env.PATH=join(env.SystemRoot||'C:\\Windows','System32')
    const proc=spawn(python,['-I','-B','-u',worker,base],{
      cwd:dirname(python),env,windowsHide:true,stdio:['pipe','pipe','ignore']
    })
    child=proc
    const fail=()=>{if(child===proc){failed=true;stop()}}
    proc.once('error',fail)
    proc.once('exit',fail)
    proc.stdin.on('error',fail)
    proc.stdout.on('error',fail)
    createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
      if(proc!==child || !pending)return
      try{
        const values=JSON.parse(line)
        if(!Array.isArray(values) || values.length!==pending.size ||
           values.some(n=>!Number.isFinite(n)||n< -1||n>1))return fail()
        clearTimeout(pending.timer)
        pending.resolve(values)
        pending=null
        // The child exits on EOF even if the MCP session ends without stop().
        proc.unref()
        proc.stdin.unref()
        proc.stdout.unref()
        idle=setTimeout(stop,90000)
        idle.unref()
      }catch{fail()}
    })
  }

  return {stop,get available(){return available()},
    async score(query,texts){
      if(!Array.isArray(texts) || texts.length>64 || typeof query!=='string' ||
         !query.trim() || texts.some(s=>typeof s!=='string'||!s.trim()))return null
      if(!texts.length)return []
      if(pending || !available())return null
      clearTimeout(idle)
      const cold=!child
      try{
        if(cold)start()
        child.ref()
        child.stdin.ref()
        child.stdout.ref()
        const reply=new Promise(resolve=>{
          const timer=setTimeout(()=>{failed=true;stop()},cold?6000:3000)
          pending={size:texts.length,resolve,timer}
        })
        child.stdin.write(JSON.stringify([short(query),...texts.map(short)])+'\n')
        return reply
      }catch{failed=true;stop();return null}
    }}
}
