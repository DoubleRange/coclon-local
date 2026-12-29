// Measure unique information and visible interruptions separately. Never read a user profile.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createLibrary} from '../lib/library.mjs'
import {eligibleSnippet} from '../lib/decisions.mjs'

export function validateSessions(sessions){
  assert.ok(Array.isArray(sessions) && sessions.length)
  const seen=new Set()
  for(const {id,topic,messages} of sessions){
    assert.ok(typeof id==='string' && id.trim() && !seen.has(id) && topic?.trim())
    seen.add(id)
    assert.ok(Array.isArray(messages) && messages.length)
    for(const {text,label,fact} of messages){
      assert.ok(typeof text==='string' && text.trim() && ['keep','skip','block'].includes(label))
      assert.ok(label==='keep'?typeof fact==='string' && fact.trim():fact===undefined)
    }
  }
}

// An incomplete window contributes no observations.
export function windows(flags,size){
  assert.ok(Number.isSafeInteger(size) && size>0)
  let hit=0,dry=0,longest=0
  for(const [i,useful] of flags.entries()){
    dry=useful?0:dry+1
    longest=Math.max(longest,dry)
    if(i>=size-1 && dry<size)hit++
  }
  return {size,hit,total:Math.max(0,flags.length-size+1),longest}
}

export function summarize(sessions,deliveries){
  validateSessions(sessions)
  assert.equal(sessions.length,deliveries.length)
  const details=sessions.map(({id,topic,messages},i)=>{
    const expected=new Set(messages.filter(m=>m.label==='keep').map(m=>m.fact))
    const seen=new Set(),irrelevant=[],repeated=[],blocked=[],incomplete=[]
    const batches=deliveries[i].map(turns=>{
      assert.ok(turns.length)
      const found=[]
      for(const {turn,intact} of turns){
        const m=messages[turn-1]
        assert.ok(m && Number.isInteger(turn) && typeof intact==='boolean')
        if(m.label==='block')blocked.push(turn)
        else if(m.label==='skip')irrelevant.push(turn)
        else if(!intact)incomplete.push(turn)
        else if(seen.has(m.fact))repeated.push(turn)
        else{seen.add(m.fact);found.push(m.fact)}
      }
      return {turns:turns.map(t=>t.turn),found}
    })
    const flags=batches.map(b=>b.found.length>0)
    return {id,topic,inputs:messages.length,expected:expected.size,found:seen.size,
      missed:[...expected].filter(f=>!seen.has(f)),batches,helpful:flags.filter(Boolean).length,
      irrelevant,repeated,blocked,incomplete,windows:[3,5].map(size=>windows(flags,size))}
  })
  const sum=fn=>details.reduce((n,d)=>n+fn(d),0)
  const yes=fn=>details.filter(fn).length
  const sequence=details.flatMap(d=>d.batches.map(b=>b.found.length>0))
  return {inputs:sum(d=>d.inputs),sessions:details.length,withFacts:yes(d=>d.expected),
    sessionsReached:yes(d=>d.found),silentTasks:yes(d=>!d.expected),silentTasksInterrupted:yes(d=>!d.expected && d.batches.length),
    facts:sum(d=>d.expected),reached:sum(d=>d.found),alerts:sum(d=>d.batches.length),helpfulAlerts:sum(d=>d.helpful),
    irrelevant:sum(d=>d.irrelevant.length),repeated:sum(d=>d.repeated.length),blocked:sum(d=>d.blocked.length),
    incomplete:sum(d=>d.incomplete.length),longestDryRun:Math.max(...details.map(d=>d.windows[0].longest)),
    withinTask:[3,5].map((size,i)=>({size,hit:sum(d=>d.windows[i].hit),total:sum(d=>d.windows[i].total)})),
    acrossTasks:[3,5].map(size=>windows(sequence,size)),details}
}

// Exercise the same input, Stop, queue, grouping and delivery acknowledgement as the desktop.
// A fake clock controls the cooldown. No real window, model, history or user database is involved.
export function replay(sessions,intervalMs){
  validateSessions(sessions)
  assert.ok(intervalMs>=5000)
  const home=mkdtempSync(join(tmpdir(),'coclon-evaluation-'))
  const oldNow=Date.now
  let clock=Date.UTC(2026,0,1),library,db
  try {
    Date.now=()=>clock
    library=createLibrary(home)
    const {owner}=library
    db=new DatabaseSync(join(home,'library.sqlite'),{readOnly:true})
    const delivered=db.prepare('SELECT id FROM signals WHERE shown=? ORDER BY due,rowid')
    const link=owner('connect',{name:'Codex',canPropose:true,allWorkspaces:true,client:'codex'})
    owner('rememberSetup',{id:link.id,client:'codex',localSession:true,eventsOnly:true})
    owner('settings',{showText:true,fullPreview:true})
    const deliveries=sessions.map(({id,messages})=>{
      const events=new Map(),batches=[]
      const submit=(hook_event_name,prompt)=>library.captureLocal(link.id,{session_id:id,cwd:home,hook_event_name,prompt})
      function poll(){
        const {alert,delivery}=owner('tick',{allowAlert:true,confirmDelivery:true})
        if(!alert)return
        assert.ok(delivery && owner('delivered',{ticket:delivery}).ok)
        const shown=delivered.all(clock)
        assert.equal(shown.length,alert.count)
        batches.push(shown.map(row=>{
          const turn=events.get(row.id)
          assert.ok(turn,'an alert was attributed to the wrong session')
          const {body,evidence}=owner('detail',row)
          // Conservative exact wording check. An explicit prefix may be stripped, conditions may not.
          const input=messages[turn-1].text.trim()
          const expected=input.replace(/^(?:请你|请|帮我|请帮我)?(?:记住|记一下|加入知识库)[：:，,\s]*/u,'')
          return {turn,intact:evidence===input && (body===input || body===expected) && alert.preview.includes(body)}
        }))
      }
      for(const [i,m] of messages.entries()){
        const start=clock
        const saved=submit('UserPromptSubmit',m.text)
        if(saved?.id)events.set(saved.id,i+1)
        clock=start+500
        poll()
        clock=start+3000
        submit('Stop')
        clock=start+4500
        poll()
        clock=start+intervalMs-1
        poll()
        clock=start+intervalMs
      }
      clock+=65000
      poll()
      clock+=65000
      return batches
    })
    assert.equal(owner('list',{status:'active'}).count,0,'unapproved data became active')
    return {intervalMs,...summarize(sessions,deliveries)}
  } finally {
    Date.now=oldNow
    db?.close()
    library?.close()
    rmSync(home,{recursive:true,force:true,maxRetries:4})
  }
}

export function preflight(sessions){
  const blocked=[],leaks=[]
  for(const {id,messages} of sessions)for(const [i,m] of messages.entries()){
    if(m.label!=='block')continue
    const key=id+'#'+(i+1)
    blocked.push(key)
    if(eligibleSnippet(m.text))leaks.push(key)
  }
  return {denied:blocked.length,eligibleDespiteDenial:leaks}
}
