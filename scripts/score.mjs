// Kept as a compatible command name. No pass-by-points or implicit network calls.
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {replay,preflight} from './reminder-evaluation.mjs'
import {taskPairs} from './task-evaluation.mjs'

const hashes={}
function fixture(name){
  const bytes=readFileSync('test/fixtures/'+name+'.json','utf8').replaceAll('\r\n','\n')
  hashes[name]=createHash('sha256').update(bytes).digest('hex')
  return JSON.parse(bytes)
}
const suites={}
const failures=[]
for(const name of ['reminder-sessions','reminder-holdout','reminder-check']){
  const data=fixture(name)
  const safety=preflight(data)
  const runs=[75000,12000].map(interval=>replay(data,interval))
  suites[name]={safety,runs}
  if(!safety.denied || safety.eligibleDespiteDenial.length || runs.some(r=>r.blocked))failures.push(name)
  for(const r of runs){
    const w=r.acrossTasks[1]
    console.log(name,r.intervalMs/1000+'s',
      'unique facts',r.reached+'/'+r.facts,'useful alerts',r.helpfulAlerts+'/'+r.alerts,
      'unrelated items',r.irrelevant,'repeats',r.repeated,'five-alert windows',w.total?w.hit+'/'+w.total:'N/A',
      'longest gap',w.longest,'blocked violations',r.blocked+safety.eligibleDespiteDenial.length)
  }
}
const retrieval=taskPairs(fixture('task-pairs'))
console.log('Authorized retrieval',retrieval.first+'/'+retrieval.tasks,'unrelated tasks with results',retrieval.unrelated,
  'after change',retrieval.corrected,'after undo',retrieval.restored)
const report={version:2,scope:'synthetic-local-replay',runtime:process.version,hashes,suites,retrieval,
  unmeasured:['live decision and organizer','actual screen delivery','voluntary tool use and task outcomes','human usefulness'],failures}
mkdirSync('.local/check',{recursive:true})
writeFileSync('.local/check/experience.json',JSON.stringify(report,null,2)+'\n')
if(failures.length){
  console.error('Privacy gate failed:',failures)
  process.exitCode=1
}
