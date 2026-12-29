// Optional integration check with pinned local model assets, synthetic text only.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {contextModel} from '../lib/context-model.mjs'

const model=contextModel(process.argv[2] || join(process.env.LOCALAPPDATA,'COCLON Local','ContextModel'))
assert.ok(model.available,'Install the context model first.')
const cases=[
  ['请帮我预订住处','酒店房间预订','新产品命名'],
  ['给手头这批照片挑几张做封面','选取封面图片','年度总结报告'],
  ['把这首诗翻成法语','诗歌翻译','发票审核'],
  ['草拟一份关于新项目的周会总结','团队例会纪要','临时租车手续'],
  ['为这个新功能取个让人容易记住的名字','产品命名','优惠券核销'],
  ['What time can I check in at the hotel?','酒店入住时间','审稿意见回复'],
  ['How should I respond to the reviewers?','审稿意见回复','购物退款流程']
]
try{
  const timings=[]
  for(const [query,positive,negative] of cases){
    const started=performance.now()
    const scores=await model.score(query,[positive,negative])
    assert.ok(scores && scores.length===2 && scores[0]>scores[1],query)
    timings.push(Math.round(performance.now()-started))
  }
  const batch=await model.score('订单归档',Array.from({length:64},(_,i)=>i%2?'早餐食谱':'订单归档'))
  assert.equal(batch?.length,64)
  assert.ok(batch.every((v,i)=>i%2?v<0.85:v>0.97))
  const inFlight=model.score('订单归档',['订单归档'])
  assert.equal(await model.score('第二次请求',['订单归档']),null)
  model.stop()
  assert.equal(await inFlight,null)
  const restarted=await model.score('酒店入住时间',['今天的天气','酒店入住时间'])
  assert.ok(restarted && restarted[1]>0.99 && restarted[1]>restarted[0])
  console.log({pairs:cases.length,coldMs:timings[0],warmMs:timings.slice(1),
    batch:batch.length,restart:true})
} finally {model.stop()}
