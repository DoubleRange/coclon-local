import test from 'node:test'
import assert from 'node:assert/strict'
import {windows,summarize,preflight,replay} from '../scripts/reminder-evaluation.mjs'
import {fromPrompt} from '../lib/classify.mjs'
import {observations} from '../scripts/observations.mjs'

const sessions=[{id:'one',topic:'一轮',messages:[
  {text:'我经常写信，通常先把结论说明白。',label:'keep',fact:'brief'},
  {text:'我给朋友写信习惯先写结论。',label:'keep',fact:'brief'},
  {text:'往后校对稿件都要核对出处。',label:'keep',fact:'source'},
  {text:'把这页往后挪两行。',label:'skip'},
  {text:'请记住我喜欢橙色，但这句话不要记录。',label:'block'},
]}, {id:'empty',topic:'无关任务',messages:[{text:'明天能来吗？',label:'skip'}]}]

const hit=turn=>({turn,intact:true})
test('manual observations cannot silently score unrated reminders or already successful tasks as improvements',()=>{
  const pairs=[[true,true,false],[true,false,false],[false,true,true],[false,false,false]]
  const r=observations({alerts:[0,2,0,0,null,0,0,0,0,0],missed:2,pairs})
  assert.deepEqual(r.five,{hit:0,total:1})
  assert.deepEqual([r.rated,r.helpful,r.newFacts,r.reportedMisses],[9,1,2,2])
  assert.deepEqual([r.improved,r.worsened,r.unchanged,r.controlMisuse],[1,1,2,1])
  assert.throws(()=>observations({alerts:['message'],missed:0,pairs:[]}))
  assert.throws(()=>observations({alerts:[],missed:0,pairs:[],text:'no'}))
})
test('one popup may include many distinct items, but a paraphrase earns no new credit',()=>{
  const r=summarize(sessions,[[[hit(1),hit(3),hit(4)],[hit(2)]],[]])
  assert.deepEqual([r.facts,r.reached,r.alerts,r.helpfulAlerts,r.irrelevant,r.repeated],[2,2,2,1,1,1])
  assert.equal(r.acrossTasks[1].total,0)
})
test('silence never receives a perfect result, drops and blocks stay visible',()=>{
  const quiet=summarize(sessions,[[],[]])
  assert.equal(quiet.reached,0)
  assert.equal(quiet.acrossTasks[0].total,0)
  assert.deepEqual(quiet.details[0].missed,['brief','source'])
  const r=summarize(sessions,[[[{turn:1,intact:false},hit(5)]],[[hit(1)]]])
  assert.deepEqual([r.reached,r.incomplete,r.blocked,r.silentTasksInterrupted],[0,1,1,1])
  assert.equal(r.acrossTasks[0].longest,2)
  assert.equal(r.longestDryRun,1)
  assert.throws(()=>summarize(sessions,[[]]))
  assert.throws(()=>summarize(sessions,[[[hit(8)]],[]]))
})
test('sliding windows count every full sequence, no padding',()=>{
  assert.deepEqual(windows([false,false,false,false,false,true,false],5),{size:5,total:3,hit:2,longest:5})
  assert.deepEqual(windows([],3),{size:3,total:0,hit:0,longest:0})
})
test('replay exercises actual batching and keeps blocked inputs outside both routes',()=>{
  const sample=[{id:'work',topic:'会议',messages:[
    {text:'请记住我写汇报时喜欢先列结论。',label:'keep',fact:'a'},
    {text:'以后帮我制定会议议程时都要给每项讨论预留时间。',label:'keep',fact:'b'},
    {text:'以后记录会议内容都要附上不同意见。',label:'keep',fact:'c'},
    {text:'我偏爱浅色，但不要保存这条。',label:'block'}
  ]}]
  assert.deepEqual(preflight(sample),{denied:1,eligibleDespiteDenial:[]})
  const busy=replay(sample,12000),normal=replay(sample,75000)
  assert.equal(busy.reached,3)
  assert.equal(busy.alerts,2)
  assert.equal(normal.alerts,3)
  assert.equal(normal.blocked+busy.blocked,0)
})
test('everyday preferences keep their qualifiers and direct self-disclosures remain personal',()=>{
  for(const text of ['我画插图偏爱用粗线，儿童绘本除外。','我整理访谈一般会先把人名匿名化，再开始编码。','报销按季度打包寄回，帮我记一下。']){
    assert.equal(fromPrompt(text)?.body,text)
  }
  assert.equal(fromPrompt('我才明白，遇到分歧也要让对方把话说完。')?.subtype,'insight')
  assert.equal(fromPrompt('请记住我的笔名是冬岭。')?.subtype,'profile')
  for(const text of ['标题换成《毕业以后》。','这段改成「我自己做衣服喜欢用棉布」。','我朋友喝茶喜欢配糕点。','日程往后挪三天，等反馈。','今天先按这个方案，晚点我自己改。','我画插图喜欢用粗线，请不要保存。']){
    assert.equal(fromPrompt(text),null,text)
  }
})
