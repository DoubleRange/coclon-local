// Synthetic scene retrieval. No client configuration, network or real library.
import {localWorker} from '../lib/ranking.mjs'
import {contextModel} from '../lib/context-model.mjs'
import {localTaskResolver} from '../lib/context-resolver.mjs'
import {createLibrary} from '../lib/library.mjs'
import {join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'

const paraphrases=[
  ["酒店入住时间","What time can I check in at the hotel?","这家酒店如何开具发票？"],
  ["会议纪要审核","帮我核对一下开会的记录","请帮忙安排会议议程"],
  ["邮件回复","帮我拟一封回信","把邮件导出成文件"],
  ["图片挑选","从相册找出最适合做封面的几张","图片尺寸批量缩小一半"],
  ["审稿意见回复","How should I respond to the reviewers?","概括这份审稿意见"],
  ["新产品命名","为这个新功能取个让人容易记住的名字","给这款产品制定价格"],
  ["诗歌翻译","把这首诗翻成法语","分析这首诗的情感"],
  ["发票审核","这张票据有没有填错，给我把把关","请帮我把发票开出来"],
  ["住宿预订","我出差要订一间房","翻译这份旅馆菜单"],
  ["订单归档","把本月全部订单存档","取消今天的订单"]
]
const actions=[
  ["文献检索","麻烦查一下近几年围绕新质生产力发表的文章","算一下这批文献的总引用次数"],
  ["审稿意见回复","请针对这份审稿意见逐条起草回复","帮我把这份审稿意见翻成中文"],
  ["邮件回复","用英文给对方回封邮件","帮我查一下邮件是否发出去了"],
  ["周报撰写","帮我写一下这周的工作周报","把我的周报下载到桌面"],
  ["论文排版","把这篇论文按期刊要求排版","把这篇论文打印出来"],
  ["短视频剪辑","帮我剪个小视频发到朋友圈","把这段短视频的原声转成文字"],
  ["界面设计","帮我设计一个设置界面","检查现有界面有没有报错"],
  ["会议纪要整理","今天开会的录音，整理成纪要","统计一下会议纪要有多少字"],
  ["旅游行程规划","帮我做个三天两晚的旅行计划","把这份行程单发给酒店"],
  ["访谈转写","帮我把采访录音转成文字","我想设计一组访谈问题"],
  ["合同审核","帮我看看这份合同有没有不合理的条款","找一下去年签过的合同"],
  ["公众号写作","为公众号写一篇面向新生的推文","统计公众号阅读数"]
]
// Includes noun-only labels whose subject is shared by different tasks.
const additional=[
  ["简历修改","请帮我润色一下这份求职简历","把这份简历转成 PDF"],
  ["数据清洗","数据表里有些行重复了，帮我去重和补缺","看看这份数据的平均值和中位数"],
  ["讲座海报设计","要办一场讲座，帮忙设计下宣传海报","把讲座海报压缩到 1 MB"],
  ["项目复盘","这个项目刚做完，帮我梳理经验教训","项目结束了，请删除临时文件"],
  ["食谱换算","食谱里是两人份的量，改成五人份","有什么适合夏天的食谱"],
  ["简体中文翻译","请把这份报告译成简体中文","这篇简体中文稿子有几处错别字？"],
  ["邮件回复","Please reply to the email from my colleague.","把昨天的邮件转发给同事"],
  ["财报分析","读完这份财报，点评一下主营业务的变化","下载这家公司上一季的财报"],
  ["访谈提纲","列一个用户访谈提纲","转写访谈录音"],
  ["代码审查","帮我审核这批刚提交的代码","统计这次新增了几行代码"],
  ["视频字幕校对","帮忙检查视频字幕里有没有错字","把视频字幕的字体换成黑体"],
  ["会议安排","替我约下周的部门例会","总结一下这场会议讨论的要点"]
]
const base=join(process.env.LOCALAPPDATA || tmpdir(),'COCLON Local')
const vectors=contextModel(process.argv[2] || join(base,'ContextModel'))
const rerank=localWorker(process.argv[3] || join(base,'Ranker'))
const mode=process.argv[4] || 'both'
assert.ok(['both','lexical','gte','vectors'].includes(mode))
const off={available:false,stop(){}}
const useVectors=['both','vectors'].includes(mode)
const useRanker=['both','gte'].includes(mode)
if(useVectors)assert.ok(vectors.available,'Install the optional context model or pass its directory.')
if(useRanker)assert.ok(rerank.available,'Install the optional ranker or pass its directory.')
const resolver=localTaskResolver(base,{vectors:useVectors?vectors:off,rerank:useRanker?rerank:off})
async function run(batch,cases){
  const home=mkdtempSync(join(tmpdir(),'coclon-context-'))
  const lib=createLibrary(home),{owner}=lib
  try{
    const reader=lib.bind(owner('connect',{canRead:true,name:'B'}).token,resolver)
    const projectId=owner('state').settings.lastProject
    for(const [title] of cases)owner('save',{title,scenes:[title],body:'一条用于评测的标准。',
      projectId,kind:'judgment',subtype:'preference',scope:'agents'})
    let correct=0,wrong=0,falseReturns=0
    for(const [scene,positive,negative] of cases){
      const found=(await reader.recall({query:positive})).map(x=>x.title)
      const extra=(await reader.recall({query:negative})).map(x=>x.title)
      if(found.length===1 && found[0]===scene)correct++
      else if(found.length)wrong++
      if(extra.length)falseReturns++
      console.log(scene,found,extra)
    }
    if(useVectors)assert.ok(vectors.available)
    if(useRanker)assert.ok(rerank.available)
    console.log(JSON.stringify({mode,batch,pairs:cases.length,correct,wrong,falseReturns}))
  }finally{
    lib.close()
    rmSync(home,{recursive:true,force:true,maxRetries:3})
  }
}
try{
  for(const [name,cases] of Object.entries({paraphrases,actions,additional}))await run(name,cases)
}finally{resolver.stop()}
