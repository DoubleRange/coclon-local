// Requires scripts/install-ranker.ps1. Synthetic development cases, no provider.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fromPrompt} from '../lib/classify.mjs'
import {join} from 'node:path'
import {performance} from 'node:perf_hooks'
import {localWorker,rankTurns,rankSingles} from '../lib/ranking.mjs'

const cases=[
["简洁",1,["首页只留一个保存按钮，其余操作收进更多。","导出弹窗只保留主要操作，高级选项折叠起来。","设置页面把低频选项藏起来，只露出最常用的操作。"]],
["按钮",0,["主页按钮使用蓝色填充。","导出弹窗的右下角放一个取消按钮。","在设置页面把按钮点击事件接到本地日志。"]],
["环境音",1,["片头用海浪原声，撤掉配乐。","这场对话只留同期声，把背景音乐拿掉。","收尾保留现场的风声，去掉音乐。"]],
["视频",0,["开头切到远景镜头。","配乐整体往前挪一秒。","把导出清晰度调到高清。"]],
["结论",1,["月报先把结论放最前面。","项目汇报第一句直接说结果，原因往后放。","周报开头先写结论，具体过程移到后面。"]],
["会议",0,["会议放在周五早上九点。","会议纪要用表格呈现。","会议室记得预订大一些的。"]],
["矛盾",0,["登录页主按钮填蓝色。","首页的主按钮换成红色。","详情页的主按钮用橙色。"]],
["字体",1,["封面的大标题就用宋体。","目录标题换成宋体字。","摘要的标题也都用宋体。"]],
["软件",1,["修复分页故障前先写一个失败用例。","合并搜索改动前先补回归测试。","修登录问题也先写测试再改代码。"]],
["跨域",0,["把图标改为灰色。","开会时间往后调一小时。","图片导出时压缩一点。"]],
["写作",1,["段落太长，拆成短句。","这段叙述再简短一些，去掉冗词。","摘要拆分长句，表达精炼一点。"]],
["操作",0,["先解压资料包并打开目录。","找到里面的资料清单。","复制清单到当前目录。"]],
["次序",1,["邮件先告诉对方怎么处理，再解释原因。","简报先把决定写出来，然后再说理由。","回复先给建议再解释来龙去脉。"]],
["研究",1,["论文表格保留三位小数。","回归结果统一显示三位小数。","描述统计表也要保留三位小数。"]],
["重复事项",0,["帮我预订明天上午去上海的机票。","帮我预订明天去上海的酒店。","帮我预订上海明天的接机服务。"]],
["主题相同",0,["导出弹窗太小了，宽一点。","导出的文件名加上项目名称。","导出完成后打开目标文件夹。"]],
["设计",1,["注册页不要装饰性的图案。","欢迎页的插画和花纹都去掉。","移除支付页里纯装饰用的图形。"]],
["分歧",0,["主页把所有设置项全部展开。","侧栏把不常用的功能折叠起来。","文档页把所有功能都显示出来。"]],
["计划",0,["下周一我要参加画展开幕式。","周二的早餐订两份煎蛋。","这段内容用繁体字显示。"]],
["研究任务",0,["论文摘要修改完了吗。","附录表格现在有几行数据。","帮我整理参考文献的作者姓名。"]],
["复用偏好",1,["写作时避免生僻术语，用常见的词。","讲解术语时改用日常说法。","写演讲稿多用通俗表达，少用术语。"]]]
const worker=localWorker(join(process.env.LOCALAPPDATA,'COCLON Local','Ranker'))
assert.ok(worker.available,'Install the local ranker first.')
try{
  let hits=0
  const times=[]
  for(const [name,expected,lines] of cases){
    const start=performance.now()
    const indices=await rankTurns(lines,worker.score)
    times.push(Math.round(performance.now()-start))
    if(indices.length===expected*3)hits++
    else console.error('Mismatch:',name)
  }
  const mixed=[cases[0][2][0],cases[1][2][0],...cases[0][2].slice(1)]
  assert.deepEqual(await rankTurns(mixed,worker.score),[0,2,3])
  const singles=await rankSingles(['我喜欢视频转场保留自然的现场声。','我希望能知道下次的排期。','我喜欢这种，具体的等我再想想。','下次开会提醒我带电脑。','我喜欢简洁的界面，高级选项都收起来。'].map((body,id)=>({id,body})),worker.score)
  assert.deepEqual(singles.map(row=>row.priority>0),[true,false,false,false,true])
  console.log({hits,total:cases.length,coldMs:times[0],warmMedianMs:times.slice(1).sort((a,b)=>a-b)[Math.floor((times.length-1)/2)]})
  assert.equal(hits,cases.length)
  // Replay every fixture as its own opportunity to notify, outside quiet hours.
  let tp=0,fp=0,fn=0,tn=0
  for(const f of ['experience-v1','experience-holdout','experience-final','experience-audit','experience-independent']){
    const lines=readFileSync('test/fixtures/'+f+'.tsv','utf8').split(/\r?\n/).filter(l=>l&&!l.startsWith('#'))
    for(const line of lines){
      const [t,,text]=line.split('|')
      const r=fromPrompt(text)
      let show=!!r
      if(r&&['preference','taste','decision'].includes(r.subtype)&&!/^(?:这次|本次|这回)?(?:请|帮我|请帮我)?(?:记住|记一下|保存为|收录|加入知识库)/.test(text)){
        const [{priority}]=await rankSingles([r],worker.score)
        show=priority>0
      }
      if(t==='-')show?fp++:tn++
      else show?tp++:fn++
    }
  }
  console.log({tp,fp,fn,tn})
  assert.equal(fp,0)
  assert.ok(tp>=181 && tp+fn===190 && tn+fp===190)
}finally{worker.stop()}
