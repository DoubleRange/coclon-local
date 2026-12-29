// Optional, separate human evaluation. No profile, network, timestamps or message text.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {windows} from './reminder-evaluation.mjs'

export function observations(data){
  const invalid=()=>{throw Error('只接受匿名标记。请按 docs/evaluation.md 的格式填写。')}
  if(!data || Object.keys(data).sort().join()!=='alerts,missed,pairs' ||
     !Array.isArray(data.alerts) || !Array.isArray(data.pairs) ||
     !Number.isSafeInteger(data.missed) || data.missed<0)invalid()
  // One entry per popup, including ignored ones. Null denotes missing feedback,
  // not a rejection. Do not join two incomplete runs across unrated alerts.
  const flags=[],runs=[[]]
  let newFacts=0
  for(const count of data.alerts){
    if(count===null){runs.push([]);continue}
    if(!Number.isSafeInteger(count) || count<0)invalid()
    newFacts+=count
    flags.push(count>0)
    runs.at(-1).push(count>0)
  }
  const w=runs.map(run=>windows(run,5))
  const result={alerts:data.alerts.length,rated:flags.length,helpful:flags.filter(Boolean).length,
    newFacts,reportedMisses:data.missed,five:{hit:w.reduce((s,r)=>s+r.hit,0),total:w.reduce((s,r)=>s+r.total,0)},
    longestObservedGap:w.reduce((n,r)=>Math.max(n,r.longest),0),
    pairedTasks:data.pairs.length,improved:0,worsened:0,unchanged:0,controlMisuse:0}
  for(const pair of data.pairs){
    if(!Array.isArray(pair) || pair.length!==3 || !pair.every(v=>typeof v==='boolean'))invalid()
    const [without,withKnowledge,misused]=pair
    if(without===withKnowledge)result.unchanged++
    else if(withKnowledge)result.improved++
    else result.worsened++
    if(misused)result.controlMisuse++
  }
  return result
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(observations(JSON.parse(readFileSync(process.argv[2],'utf8'))),null,2))}
  catch{console.error('匿名评测输入不可用，请核对 docs/evaluation.md。');process.exitCode=1}
}
