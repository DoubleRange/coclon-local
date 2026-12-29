// Only user-authored text. Suggestions never change the user's profile.
export const subtypes = {
  judgment: {
    profile:'个人资料', character:'性格与自我认识', values:'价值观',
    experience:'经历', insight:'感悟', taste:'审美', preference:'偏好', decision:'项目决定',
  },
  memory:{ note:'笔记', reference:'资料', fact:'事实' },
  skill:{ method:'工作方法', package:'技能文件' },
}
export const personalTypes = ['profile','character','values','experience','insight']
// Legacy coarse topics are used only for query compatibility and internal
// coherence checks. They never register a scene or supply a draft tag.
const legacyTopics = [
  ['视频创作', /视频|短片|剪片|剪辑|片尾|分镜|转场|配乐|拍摄|镜头|纪录片|影片|电影|采访片|访谈片|剧情片|影片制作|运镜|调色|片子|片头|画外音|配音|配色稿/],
  ['学术研究', /学术|实证|课题|稿件|同行评议|理论贡献|文献|回归分析|因果识别|研究设计|审稿|期刊|论文/],
  ['产品设计', /界面|交互|页面|首页|登录页|详情页|按钮|原型|弹窗|控件|导航栏|表单|设计稿|产品设计|网页|交互设计|应用设计|\bui\b/iu],
  ['写作', /文案|写作|写稿|文章|行文|措辞|文风|叙事|写文章|标题|小红书|公众号|新闻稿|演讲稿|书面表达|写报告/],
  ['软件开发', /代码|接口|单元测试|合并请求|开源项目|编程|修复问题|开发时|上线前|函数|测试用例|重构|提交前|部署|前端|后端|数据库|调试|程序/],
  ['工作沟通', /邮件|开会|会议|报告会|汇报时|团队沟通|沟通|同事|工作汇报|演讲|客户|周报/],
  ['日常生活', /日常生活|旅行|出游|跑步|日记|饮食|运动|做饭|早餐|菜谱|家居|家人/],
]
const compact = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'')
export function guessScene(text) {
  return legacyTopics.find(([,test]) => test.test(text))?.[0] || ''
}

function titleOf(body) {
  let first = body.split(/[\r\n]/u).map(x => x.trim()).find(Boolean) || ''
  first = first.replace(/^(?:#+\s*|请记住[，,:：\s]*|记一下[，,:：\s]*)/u,'')
  const units = Array.from(first)
  return units.length <= 28 ? first : units.slice(0,27).join('') + '…'
}

const introspection = /我(?:一直|过去|原来|曾经)以为[^。！？\n]{2,80}(?:才发现|才理解|才懂)|我(?:才|终于|现在|今天|渐渐|慢慢|突然|最近|真正|逐渐|这才|后来|这两天|越来越|这几年|这一年|开始|才算|好像|其实|也|忽然|一直|算是)*(?:意识到|明白了|发现自己|领悟|认识到|醒悟|想通了|感悟到|体会到|懂得了)|这(?:几天|段时间|件事)让我(?:明白|意识到|体会到)|我最大的感(?:悟|触)|感悟[：:]|原来我|对我来说最重要|(?:突然|忽然|慢慢|终于|渐渐|这才)(?:懂了|明白了|领悟到|想通了)[，,：:\s]/u
const identity = /我的性格|我(?:觉得自己|认为自己|自认|一向|属于|骨子里|其实|算是|是个|是一个|天生|这个人|性格|比较|有点|一直是|很)[^。？！\n]{0,18}(?:内向|外向|谨慎|敏感|理性|感性|慢熟|慢热|独立|严谨|乐观|急性子|性格)|我(?:其实|一直|算)?是(?:个|一个).{1,16}的人/u

const routine = /我(?:总是|一般|习惯|一向|通常)(?:这样|这么)(?:做|操作|安排).{0,50}(?:先|第一步)|(?:我(?:们)?(?:的|常用|平常|一贯|日常|总结|惯用|标准|固定)|常用的|固定的)[^，。！？\n]{0,16}(?:流程|做法|步骤|方法|操作顺序|工作流)(?:是|为|如下|[，,：:])/u
const standing = /(?:始终|一贯|一律|每回|往后|无论|不论|凡是|不管|任何时候)[^。？！\n]{0,46}(?:都|要|请|保持|遵循|首选|优先|默认|注意|倾向|尽量)|(?:界面|设计|排版|风格|画面|配色)[^。？！\n]{0,15}(?:始终|一直)保持/u

// A subject may separate “我” from the habit. Keep the original sentence
// and its exceptions, without inferring a rule from a single action.
function practice(text) {
  if (/我(?:的)?(?:朋友|同事|客户|家人|同学|老师|老板)|(?:他说|她说|别人|对方|听说|有人说|转告)|我(?:希望|想让|觉得|估计|以前|过去|曾经)|也许|可能会|希望.{0,6}喜欢/u.test(text)) return false
  return /我[^。！？\n，,]{1,18}(?:偏爱|更爱|喜欢|偏好|习惯|倾向于|一向|一贯|通常|一般会|一直要求|总会|向来|从来不|有(?:个|条)规矩)/u.test(text) ||
    /(?:^|[，,。])(?:我[^。！？\n，,]{1,20}|[^。！？\n，,]{1,10}我)[，,](?:一般|通常|每逢|一向|总是|从来|平常|习惯|往往|惯例)/u.test(text) ||
    /(?:有|遵循|坚持)(?:一)?(?:个|条|项)(?:原则|规矩|习惯)[是，,：:]|我[^。！？\n]{1,24}只要[^。！？\n]{1,18}就(?:一定|都|要|会)/u.test(text) ||
    /(?:今后|之后|往后)我[^。！？\n]{1,18}[，,]会先|(?:做|写|排|准备)我的[^。！？\n]{2,12}时[，,]/u.test(text)
}
const hindsight=/我(?:才|终于|慢慢|渐渐|现在才|想)明白[了，,。]|我(?:也|刚)?想明白|我(?:这才|终于|才)懂得[了，,。]/u
const background=/我[^。！？\n]{1,20}[，,](?:曾经|过去|以前)(?:在|有(?:过|.{1,5}年)|做过|当过|从事过)/u
const laterChange=/(?:往后|从(?:下[周月期次轮版]|现在|明天|今后)(?:开始|起)?|今后|以后)[^。！？\n]{0,16}(?:改用|改成|改为|统一用|不再用)/u

// Two weak signals together can justify a review, not a personal trait:
// a first-person need with a reason/condition, or a settled standard.
function contextualRequest(text){
  if(text.length<12 || !/[，,。；;：:]/u.test(text) ||
     /(?:转告|转发|代写|改写|原文[：:]|客服|刚才那|这份|这一段|今天|今晚|明天|这周|马上|现在就|截止|赶紧|待会|我朋友|我同事|我客户|我老板|他们|她们|你们|(?:说|写道)[“「：:])/u.test(text))return false
  if(/(?:统一|口径|规范|标准|定下来了|已决定|定好了|惯例|是个例外|是例外|原先的规则|改回原来)/u.test(text) &&
     /(?:我们|项目|确定|决定|改成|改用|保留|只要|必须|一律|还要|取消|撤掉|作废|都用|就[用按在写])/u.test(text))return true
  const need=/我(?:只|需要|最|受不了|(?:倒是|还|也)?能接受)|对我|合我|给我[^，。]{1,15}(?:时|建议|用)|我[^，。]{1,14}(?:常年|老是|很难|最容易|条件|底线)/u
  const reason=/才(?:能|会|不|好)|不然|否则|比[^，。]{1,12}好/u
  return need.test(text) || (text.includes('我') && reason.test(text))
}

// Positive self-descriptions take priority over a workflow embedded in
// them. This is also checked independently of a client-supplied label.
export function personalSignal(text) {
  if (introspection.test(text) || hindsight.test(text)) return 'insight'
  if (/我(?:自己)?的(?:笔名|艺名|昵称|英文名|曾用名|网名)(?:是|叫|用)/u.test(text)) return 'profile'
  if (background.test(text)) return 'experience'
  if (/我(?:目前|现在|原来)?的(?:名字|姓名|专业|学历|职业|生日|职位|母校|身份|家乡|故乡|籍贯)|我(?:叫|毕业于|目前是|从事|就读于|任职于|出生在|的工作是|读的是|现在是(?:一名|一个)|是一名)/u.test(text)) return 'profile'
  if (identity.test(text)) return 'character'
  if (/我(?:一直|始终|最|特别|更)*(?:看重|重视|相信|在乎|珍视)|我的(?:底线|原则|价值观)|对我(?:而言|来说)[^。？！]{0,22}(?:最重要|很重要|更重要)/u.test(text)) return 'values'
  if (/我(?:曾经|当年|过去在|小时候|经历过|第一次|上大学时|那时候)|那一年我/u.test(text)) return 'experience'
  return ''
}

export function classify(raw) {
  const body = raw.trim()
  const sample = body.slice(0,2400)
  let kind = 'judgment', subtype=personalSignal(sample)
  if (subtype) return {title:titleOf(sample),kind,subtype,body,scenes:[]}
  if (routine.test(sample) || /(?:记住|保存|收录|整理|形成|沉淀|提炼|存成).{0,16}(?:技能|流程|方法|步骤)|(?:先|第一步|首先).{1,400}?(?:再|第二步|然后|接着).{1,400}?(?:最后|第三步|接着|再)|操作流程[：:]|工作方法[：:]/su.test(sample)) {
    kind = 'skill'; subtype = 'method'
  } else if (/这次|此次|这回|这个项目|本项目|只限|这版|仅此|本次|这条片/u.test(sample)) {
    subtype = 'decision'
  } else if (/审美|简洁|留白|风格|极简|构图|配色|转场|现场声|环境声|呼吸声|背景声|底噪|自然声|配音风格|静音片段|音色|氛围感|色调|字体|颜色|配乐|声音|画面|视觉|自然光|留黑|排版|黑白|排字|低饱和|高饱和|手写体|衬线|颗粒感|柔和|克制的|明暗|镜头语言|美感|设计感|音效|色彩|光线|色系|(?:[红橙黄绿青蓝紫黑白灰棕粉米暖冷木金银])色|饱和度|对比度|景深|质感|手绘|水彩|胶片|极繁/u.test(sample)) {
    subtype = 'taste'
  } else if (standing.test(sample) || /我(?:(?:在|平时|经常|一直|做|写|每逢|每当|通常)[^，。！？\n]{1,20})?(?:一向|一直|通常|平时|更|不|比较|很|最|特别|还是|一般|往往|始终)*(?:习惯|喜欢|倾向|偏好|希望|讨厌|愿意|偏爱)|(?:更|最)(?:倾向|喜欢|偏爱|习惯)|以后|今后|下次|每次|往后|从今|一律|优先|默认|请记住/u.test(sample)) {
    subtype = 'preference'
  } else if (practice(sample) || laterChange.test(sample)) {
    subtype = 'preference'
  } else {
    kind = 'memory'
    subtype = /资料|文献|来源|参考|https?:\/\//iu.test(sample) ? 'reference':'note'
  }
  return { title:titleOf(sample) || subtypes[kind][subtype], kind, subtype, body,
    scenes:[] }
}

export function sensitive(text) {
  const normalized = text.normalize('NFKC').replace(/[\p{Cf}]/gu,'')
  if (normalized.includes('@') && /[^\s@]@[^\s@]{1,128}\.[^\s@]/u.test(normalized)) return true
  return /(?:密[码钥]|验证码|身份证|银行卡|口令|授权码|登录码|动态码|短信码|取件码|安全码|恢复码|提取码|识别码|令牌|私钥|护照|手机号|账号|帐号|住址|邮箱|家庭地址|助记词|(?:访问|登录|身份|认证|密钥)凭据|凭据\s*[:=]|信用卡|api[ _-]?key|pass(?:word|code|wd)|(?:access|auth|refresh)[_ -]?token|(?:token|authorization|secret)\s*(?:[:=]|是|为)|bearer\s+|-----BEGIN |(?:sk|ghp|xox[bap])[-_][a-z0-9_-]{10,}|(?:^|[^\d])1[3-9](?:[\s-]?\d){9}(?!\d)|\b\d{15,19}[0-9x]?\b)/iu.test(normalized)
}

export function declinesRecording(raw) {
  // Check the whole turn, including omitted tasks and spaced-out vetoes.
  // A privacy request must not be sent to a provider for interpretation.
  const text=compact(raw.replace(/[\p{Cf}]/gu,''))
  if(/(?:不要|别|不用|不能|不可以|不可|勿|禁止|不许|不准|不应|不想|不愿|不希望|拒绝|无需|不允许|暂不|避免|严禁|切勿|不再|不).{0,32}?(?:外发|外传|外泄|传送|递交|发[至给到往出]|传[至给到往出]|送[至给到往出]|转发|上传|上云|联网|出本机|离开本[地机]|分享|共享|同步到|交给.{0,10}(?:模型|第三方|平台|云端)|调用.{0,8}(?:模型|api))|(?:只|仅|限|留|保留|保存|存储|留存|放|存)(?:能|可|供|限|允许)?(?:保留|保存|存储|处理|运行|留存|放|留|存)?(?:到|于|在|给|用)?(?:本地|本机|我的电脑|这台电脑|本设备|离线)|(?:本地|本机|离线)(?:处理即可|处理就好|就好|就行|专用|限定)|(?:dont|donot|never|mustnot|pleasedont|no)(?:send|transmit|upload|share|forward|sync|cloud|external|passon)|(?:local|offline|ondevice)only|keep(?:it|this|thismessage|everything)?(?:local|offline|ondevice)/u.test(text))return true
  return /(?:不要|别|不用|不需要|没必要|无需|不必|不能|不可|勿|拒绝|禁止|不许|不应|不想|不准|不希望|避免|暂不|无需再|不做|不予|不作).{0,12}?(?:记|收录|收进|收集|进库|放进|留档|留底|纳入|存|储存|保留|保存|暂存|写入|留存|追踪|学习|入库|提取|推断|分析|归档|上传|加到|加入|放入|发送|外传)|不(?:入库|记录|记住|保存|收录|留档|存$)|仅供这次|别留痕|忘(?:掉|记这)|清除记忆|仅限本次|只在本轮|不留痕|移除这条|别留记录|不进库|不要留痕|不要留下|不留存|当我没说|不用收着|不用收进|不要放进|不纳入|不收进|不建档|(?:dont|donot|never|pleaseavoid)(?:save|store|remember|record|log|keep|memorize)/u.test(text)
}

// Require a direct instruction at a clause boundary. Keep the adjacent
// first-person qualifier in the evidence, but leave the current task out.
const remember=/(?:^|[，,。；;\n])\s*((?:(?:然后|另外|还有|同时)?(?:请你|请帮我|请|你|帮我)?记住)[：:，,\s]*(?=以后|今后|往后|每次|从今|下次))/u
function standingRequest(text) {
  const match=remember.exec(text)
  if(!match)return null
  const start=match.index+match[0].length-match[1].length
  const qualifier=/(?:^|[，,。；;\n])\s*((?:请注意[，, ]*)?我(?:只关注|只看|只接受|更偏好|更喜欢|一向|通常|偏好)[^，,。；;\n]{2,90})$/u.exec(text.slice(0,match.index))
  return {start:qualifier?match.index-qualifier[1].length:start,command:match[1]}
}
export function explicitReminder(text) {
  return /^(?:这次|本次|这回)?(?:请你|请|帮我|请帮我)?(?:记住|记一下|保存为|收录|加入知识库)/u.test(text) ||
    /(?:帮我|请你?|替我)(?:记住|记一下)(?:[，,。！!]|$)/u.test(text) ||
    !!standingRequest(text)
}

// Keep unrelated follow-up tasks out of the saved quote and optional API.
export function promptFragment(text) {
  const line=text.trim()
  const request=standingRequest(line)
  const fragment=request?line.slice(request.start):line
  // A conjunction alone cannot tell us that the next clause is a separate
  // task. Restrict trimming to a new imperative, keeping scope and exceptions.
  const next=/[\s，,。；;]+(?=(?:(?:另外|此外|还有就是|然后)[，,\s]*(?:还|也)?(?:请你?|再)?(?:帮我|给我|替我)|(?:另外|此外|还有就是|然后)[，,\s]*请(?:你)?(?:打开|下载|新建|运行|执行|生成一份|查一下|整理一下)|再帮我|顺便(?:请|把|再|帮)|接下来(?:请|先|帮)|现在(?:请|先|帮)))/gu
  for(const match of fragment.matchAll(next)){
    const tail=fragment.slice(match.index+match[0].length)
    if(/^(?:另外|此外|还有就是|然后|再|顺便|现在|接下来)[，,\s]*(?:还|也)?(?:请你?|再)?(?:帮我|给我|替我)?(?:记住|记一下|保留|注明|标明|注意|排除|列出|附上|加上|标出|补充|翻译|区分|包括|把.{0,18}(?:附上|列出|译成|翻译|保留))/u.test(tail))continue
    if(/(?:例外|除外|除非|不受|不包括|不限|不适用|破例|仍然|依旧|每次|始终|以后|今后|一律|长期|默认)/u.test(tail.split(/[。；;\n]/u,1)[0]))continue
    return fragment.slice(0,match.index).trim()
  }
  return fragment
}

// Keep ambiguous text out. Only a voluntarily enabled prompt hook calls
// this function. Never inspect files, previous conversations or clipboards.
export function fromPrompt(raw) {
  if (typeof raw !== 'string' || raw.length > 1400 || raw.includes('\0')) return null
  if (declinesRecording(raw) || /[\p{Cf}]/u.test(raw) || sensitive(raw)) return null
  const input = promptFragment(raw)
  const request=standingRequest(input)
  const unquoted=raw.replace(/[「“][\p{L}\p{N} _.-]{2,40}[」”](?:项目|课题)/gu,'')
  if(request && /[“”"'「」『』<>【】\x60]|例如|比如|举例|假如|假设|转述|原话|引用|模拟|扮演|示例|测试用例|聊天记录|台词|文案[：:]|(?:说|要求|表示|回复|转告|告诉我|提醒我|提到|写道)[，,。；;：:\s]|(?:同事|客户|老师|老板|领导|他|她)(?:让|叫|请)|(?:翻译|改写|润色|复述|改成|写成|分析|总结).{0,25}[：:]/u.test(unquoted))return null
  // A recurring output format may request translated abstracts. Never treat
  // a translation task or its source text as a standing instruction.
  const context=request?raw.replace(/(?:摘要|标题|题目|关键词)翻译(?:好|成(?:中文|英文|汉语))?(?=后?(?:并|再)?(?:附上|列出|给我|放在|一并附上)|[，,。；;\s]|$)/gu,''):input
  // An explicit name can be only one or two characters. This exception
  // applies to the length gates only, never to the privacy/context filters.
  const shortName=/^(?:请你|请|帮我|请帮我)?(?:记住|记一下)[：:，,\s]*我叫(?!什么|谁|你|他|她)[\p{L}]{1,2}[。！!]?$/u.test(input)
  if ((!shortName && input.length < 6) || /[?？]|\x60{3}|https?:\/\/|[<>{}\[\]]|(?:^|\n)[>#]|[A-Za-z]:[\\/]|\/(?:Users|home)\/|^\s*["“‘「『]/u.test(input)) return null
  // Quoted examples and text editing instructions are poor evidence
  // of the author's own preferences, even when written in first person.
  if (/仅供参考|不要推广|举例|只是(?:一?个|用作|当作|拿来做)?例子|^(?:比如|例如)|(?:比如|例如)我|假设(?:我|你|她|他|用户|有|某|这样|一下|这是)|^假设|转述|^引用|引用(?:下|这|以|的|我|他|别|她|原|语|自|“|「)|示例|扮演|模拟|翻译|请(?:分析|总结|阅读|修改|润色|提炼)|原话|口吻|旁白|角色对白|演示用例|测试用例[：:]|(?:草稿|台词|文案|段子|小说|剧本|字幕|故事|摘录)[：:]|会议纪要|聊天记录|对话内容/u.test(context)) return null
  if (/[她他你人客户师说]说|(?:[^\s]{1,8})(?:说|表示|提到|认为|称|回复)[：:“「，,\s]*我(?:更|一直|偏|喜|很|最|一向|通常|习惯|的性格)|对方认为|对方表示|刚才说|据说|她的偏好|他的习惯|^(?:不要|别|请勿|不许|他|她|对方|老板|领导|组长|导演|客户说|同事说)/u.test(input)) return null
  if (/[“‘「『"][^”’」』"\r\n]{0,60}我|(?:这句|这段|上面|下面|这话|这行|句子).{0,25}(?:改成|改为|改写|仿写|复述|润色)/u.test(input)) return null
  // Questions and tentative planning often lack a final question mark.
  if (/你能|能帮我|如果我|假如|你觉得|问一下|请问|怎么办|怎么做|如何才能|是不是|是否需要|请确认|请检查|请排查|请查一下|有没有可能|要不要|需不需要|还是.{0,24}(?:呢|吗|比较好|更好)[。！!]*$|(?:[吗嘛呢]|好不好|可不可以|对不对|行不行|合适不合适)[！!。…\s]*$/u.test(input)) return null
  if (/去哪里|该怎么|以后怎么|以后如何|喜欢哪|有没有|猜得|不知道怎么|我也说不上|说不清楚|什么时候.{0,16}(?:最好|合适|才好)|可能是我|或许我|也许我|(?:也许|可能|大概|说不定|或许)(?:以后|下次|今后)|(?:以后|回头|过几天|有空)再(?:说|看|想|做|决定|定|考虑|研究|讨论|处理)|开玩笑|不(?:太|是很)?确定|说不准|还没想好/u.test(input)) return null
  if (/[\r\n]/u.test(input) && !/^(?:请)?(?:帮我)?记住|^以后|^今后|^工作方法[：:]/u.test(input)) return null
  const explicit = !!request || /^(?:这次|本次|这回)?(?:请你|请|帮我|请帮我)?(?:记住|记一下|保存为|存成技能|收录|加入知识库|整理成技能|工作方法|感悟)[：:，,\s]?/u.test(input)
  const personal = introspection.test(input) || hindsight.test(input) || background.test(input) || identity.test(input) || /我的(?:原则|价值观|专业|职业)是|我(?:现在|目前)的(?:职业|专业|工作)是|对我(?:来说|而言)[^。？！]{0,22}(?:很|最|更)重要|我(?:毕业于|就读于|任职于|从事|读的是|是一名|出生在|曾经在|小时候|当年在)|我(?:始终|一直)?相信[^。！？]{1,60}(?:最重要|更重要|值得|原则|意义|很重要|比.{1,16}重要)/u.test(input)
  // A book or film title can contain words like “以后”. Evaluate intent outside it.
  const intent=input.replace(/《[^》]*》/gu,'标题')
  const durable = standing.test(intent) || routine.test(intent) || /以后|今后|下次|每次|往后|从今|一律|习惯于|我(?:(?:在|平时|经常|一直|做|写|每逢|每当|通常)[^，。！？\n]{1,20})?(?:一直|一向|平时|通常|更|不|很|比较|最|特别|始终|还是|一般|往往)*(?:喜欢|偏好|讨厌|倾向|习惯|看重|重视|在乎|珍视|偏爱)|默认(?:都|使用|采用|选择)|长期保留/u.test(intent)
  const asked=explicitReminder(input) && !/[“”"'「」『』]|(?:同事|客户|老师|老板|领导|他|她)(?:让|叫|请)|说[，,。：:]/u.test(input)
  const contextual=contextualRequest(intent)
  if (!explicit && !personal && !durable && !practice(intent) && !laterChange.test(intent) && !asked && !contextual) return null
  if(!explicit && /往后(?:挪|移|推|调|延)|向后挪/u.test(intent) && !practice(intent))return null
  if (!explicit && !hindsight.test(input) && /这次|仅此|今天先|本次|这个项目|这(?:一)?版|这(?:一)?回|这(?:一)?次|这条片|临时|我偶尔|偶尔我|先别|算了|仅今天|仅这|这一个|这张|这段|刚刚/u.test(input)) return null
  if (!explicit && !personal && /暂时|暂定|暂且|今天就|眼下先|只为这一回/u.test(input)) return null
  if (!explicit && /第[一二三四五六七八九十\d]{1,3}(?:个|张|版|稿|幅|套|页|款)|[左右]边那|这个版本|那张|这几个|今天以后|明天以后|以后(?:可能|也许|估计|大概)|等.{0,20}以后再/u.test(input)) return null
  if (!explicit && /每次|以后|下次|今后/u.test(input) && /都会?(?:卡|崩|错|失败|报错|闪退|死机|不行|无响应)|卡住|出问题|闪退|死机|卡死|黑屏|无响应|报错|无法启动|运行失败|发生错误|(?:都会|就会|总是|有时|总会).{0,8}(?:消失|关闭|重复|卡|跳出|弹出|丢失|没反应|打不开)|缺陷|能不能|可不可以|会不会/u.test(input)) return null
  if (!explicit && /^(请问|给我|帮我|请帮我|写一|如果|能否|你|评估|分析)/u.test(input)) return null
  if (!explicit && /^(?:嗯|好的?|那)?我(?:很|更|还是|比较|也|特别|真的|不|最)*(?:喜欢|偏好|讨厌|偏爱)(?:这个|那个|这里|那个版本|这一种|这样|这样做|这样子|刚才的|这一版|前者|后者|上一个|第二个|它|你)[。！!…~～]*$/u.test(input)) return null
  const body = request?input.replace(request.command,'').replace(/^请注意[，, ]*/u,'').trim():
    input.replace(/^(?:请你|请|帮我|请帮我)?(?:记住|记一下|加入知识库|保存为技能|存成技能|收录|整理成技能)[：:，,\s]*/u,'').trim()
  if ((!shortName && body.length < 5) || /^我叫(?:什么|谁)/u.test(body)) return null
  const candidate = classify(body)
  if (/^(?:请|帮我|请帮我)?(?:保存为技能|存成技能|整理成技能)/u.test(input) && !personalTypes.includes(candidate.subtype)) {
    candidate.kind = 'skill'; candidate.subtype = 'method'
  }
  if (/^(?:请|帮我|请帮我)?加入知识库/u.test(input) && !personalTypes.includes(candidate.subtype)) { candidate.kind = 'memory'; candidate.subtype = 'note' }
  if (!explicit && !asked && !contextual && candidate.kind === 'memory') return null
  return candidate
}

export function matchesException(except, phrase, scene) {
  if (!except) return false
  const target = compact(phrase)
  const domain = compact(scene)
  return except.split(/[，,；;、\n|]/u).some(part => {
    const word = compact(part.replace(/^(除非|除了|仅限|当|如果)|(?:的时候|时除外|除外|场景下|时)$/gu,''))
    return word.length >= 2 && (target.includes(word) || domain.includes(word))
  })
}
