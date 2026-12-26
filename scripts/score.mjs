// Run after scripts/verify.ps1. Only the offline desktop workflow is scored.
import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const read=name=>readFileSync('.local/check/'+name,'utf8')
const report=JSON.parse(read('release.json'))
const checks=JSON.parse(read('verified.json'))
const digest=createHash('sha256').update(readFileSync('release/可可龙.exe')).digest('hex')
assert.ok(checks.pass && checks.releaseSha256.toLowerCase()===digest && report.sha256.toLowerCase()===digest)
const everyday=JSON.parse(read('everyday.json'))
assert.ok(everyday.length>=28 && everyday.every(item=>item.pass),'privacy, fidelity and review checks are prerequisites')
const runs=report.measurements
assert.deepEqual(runs.map(r=>r.mode).sort(),['handoff','personal','quick'])
assert.ok(runs.every(r=>r.result==='pass' && r.startupMs>0 && r.stopReturnToReviewMs>0))
const log=read('ui.log')
assert.ok(log.includes('UI OK') && /^# fail 0\r?$/m.test(read('node-tests.txt')))
const passed=label=>log.includes(' PASS '+label)
const points=tasks=>4*tasks.filter(task=>task.every(passed)).length
const connect=points([
  ['detected client preselected','no project selector','write isolated config','individual setup installs only reminders','optional tools default to no proposals'],
  ...['claude','cursor','hermes','dsh'].map(client=>['discovery starts off','installed with discovery',
    'removed only its own settings'].map(label=>client+' '+label))
])
const review=points([
  ['A1 A8 input capture and deduplication','A9 grouped presentation'],
  ['A3 foreground unchanged','A4 private text hidden'],
  ['A6 later preserves pending','A7 ignored suggestion restores to pending'],
  ['A5 quick private save by one click','undo from tray without main window'],
  ['D2 same viewport for text, scope and decision','D2 real reminder to approved in two clicks']
])
const control=points([
  ['project inference leaves visibility private','change project and approve independently'],
  ['C3 confirmed scope reaches another process','C8 review undo'],
  ['personal records kept apart from scene projects','past inputs and personal material stay local'],
  ['file title without invented scenes','Word body classified without preset scenes'],
  ['offline default','manual mode makes no auto call','model cannot rewrite, approve or share','local fallback keeps candidate after API failure']
])
const {positive,negative,score:recognition}=JSON.parse(read('measure.json'))
assert.equal(positive+negative,380)
assert.ok(recognition>=0 && recognition<=20)
const [,list,search]=log.match(/rendered n=32 list p95=([\d.]+) search p95=([\d.]+)/)
const ratio=(key,limit)=>runs.filter(r=>r[key]<=limit).length/runs.length
const speed=5*(ratio('startupMs',3000)+ratio('stopReturnToReviewMs',2000)+Number(+list<=100)+Number(+search<=100))
const total=connect+review+control+recognition+speed
const result={digest,connect,review,control,recognition,speed,total:Number(total.toFixed(2))}
console.log(result)
writeFileSync('.local/check/offline-score.json',JSON.stringify(result,null,2))
if(total<95)process.exitCode=1
