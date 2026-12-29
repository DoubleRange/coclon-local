import {matchesException} from './classify.mjs'
const lower=s=>s.normalize('NFKC').trim().toLowerCase()

// Match words from the task, not a preselected list of scenes. A single
// shared subject (e.g. 论文 in 论文排版) cannot match an action + subject.
const taskSegmenter = new Intl.Segmenter('zh',{granularity:'word'})
// These are action synonyms, not a list of allowed scenes. Unfamiliar user
// labels use the same word matcher and, optionally, local semantic search.
const verbs = [
  ['检索','查找','搜索','找','搜','查','搜集','找出','查阅','搜寻','搜一下','筛选','search'], ['修改','改','修订','润色'],
  ['回复','回应','答复','回信','reply','respond'], ['审核','审查','核对','检查','校对'], ['剪辑','剪片'],
  ['翻译','译成','翻成','英译','中译'], ['排版','版式'], ['设计'], ['概括','总结','归纳'],
  ['导出'], ['清洗'], ['归档','存档'], ['换算'], ['测试'], ['配音'],
  ['转写','转录','转成文字','转为文字','语音转文字','转文字','听写','transcribe'],
  ['统计','计算','算一下','数一数','计数','测算','count','calculate'],
  ['整理','梳理'], ['下载','download'], ['打印','print'], ['压缩','压小'], ['替换','换成','更换'],
  ['解释','讲解','说明含义','explain'], ['发送','发给','转发'], ['删除','删掉'],
  ['写作','撰写','写一篇','写一份'], ['规划','计划安排'], ['预订','预定','订房']
]
const taskAliases = new Map([
  ...verbs,['文献','论文','papers','literature'],['审稿','审稿意见','审稿人','评审意见','评审专家','reviewer','reviewers'],
  ['界面','ui'], ['ppt','幻灯片'], ['邮件','电邮','email'], ['采访','访谈'],
  ['诗歌','诗','诗词'], ['照片','相片','图片'], ['录音','音频'],
].flatMap(group => group.map(word => [word,group[0]])))
const actions=new Set(verbs.map(words=>words[0]))
// ICU can split a compound like 电邮 into two single characters in context.
// Normalize known compounds first, leaving Latin aliases to whole-word matching.
const compounds = new RegExp([...taskAliases.keys()].filter(t=>/^\p{Script=Han}{2,}$/u.test(t)).sort((a,b)=>b.length-a.length).join('|'),'gu')
function taskTerms(value) {
  const terms = new Set()
  let canonical = ''
  const phrase=value.replace(/回信/gu,'邮件回复')
  function add(word){terms.add(word);canonical+=word}
  function free(part){
    for (const {segment,isWordLike} of taskSegmenter.segment(part)) {
      if (isWordLike) add(taskAliases.get(segment) || segment)
      else canonical+=segment
    }
  }
  let offset=0
  for(const match of phrase.matchAll(compounds)){
    free(phrase.slice(offset,match.index))
    add(taskAliases.get(match[0]))
    offset=match.index+match[0].length
  }
  free(phrase.slice(offset))
  return {terms,canonical,actions:[...terms].filter(s=>actions.has(s))}
}
// Keep the original wording for exception checks. A suggested task label may
// help recall but cannot remove a negation or overrule an explicit action.
export function matchTask(phrase,intent='') {
  const text = lower(phrase), query = taskTerms(text), cache = new Map()
  const hint=intent?taskTerms(lower(intent)):null
  const negative=[...text.matchAll(/(?:不用|无须|不要|别再|别去|(?<![类识分区])别|不需要|无需|不必|不做|不想|不是|不(?=查|搜|找|检索|翻译|审核|回复))([^，。；！？、,\n]{1,42})/gu)]
    .map(m=>taskTerms(m[1]))
  const compare = label => {
    if (!cache.has(label)) {
      const {terms,actions:ops} = taskTerms(label)
      const literal = /\p{Script=Han}/u.test(label) && label.length>1 && text.includes(label)
      const shared = [...terms].filter(term=>query.terms.has(term))
      const negated=negative.some(n=>ops.some(op=>n.terms.has(op)) || [...terms].every(w=>n.terms.has(w)))
      const otherAction=ops.length>0 && query.actions.length>0 && !ops.some(op=>query.terms.has(op))
      const full=literal || (terms.size>=2 && shared.length===terms.size)
      // With an explicit action, a noun phrase alone is insufficient for
      // semantic expansion. If "meeting arrangements" was rejected for
      // "summarize the meeting", never promote the nearest unrelated noun.
      const inferred=!!hint && terms.size>0 && [...terms].every(term=>hint.terms.has(term))
      const nounOnly=!ops.length && query.actions.length>0 && !full && !label.includes(text)
      const conflict=negated || (nounOnly && shared.length>0) || (otherAction && !literal && !label.includes(text))
      const complete=!conflict && (full || inferred)
      // Do not let a different subject or action win by recency. A bare
      // keyword (including a multi-token phrase from the label) stays usable.
      const partial = !complete && !label.includes(text) && shared.length<query.terms.size &&
        shared.some(term=>term.length>1)
      cache.set(label,{complete,partial,conflict,semantic:!nounOnly,shared:shared.length})
    }
    return cache.get(label)
  }
  // A synonym must not silently remove an exception, e.g. 经典论文 vs 经典文献.
  const excluded = (except,label) => except && (matchesException(except,phrase,label) || matchesException(except,intent,label) ||
    matchesException(taskTerms(lower(except)).canonical,query.canonical,taskTerms(label).canonical))
  return {compare,excluded}
}

// Keep the best hit first. A long list of rules for a single scene should
// leave room for a reference and a method when those are available.
export function contextOrder(ranked) {
  const kinds=new Set(),first=[],rest=[]
  for(const item of ranked){
    if(kinds.has(item.kind)) rest.push(item)
    else {kinds.add(item.kind);first.push(item)}
  }
  return [...first,...rest]
}

// A broad retrieval request can be phrased as a negative instruction.
// Do not let its literal keywords defeat the user's explicit opt-out.
export const declinesContext=text=>/(?:不用|(?:不要|无需|禁止|别再?|不允许|不必|不)(?:再|去|自动|主动)?(?:检索|查[看询]?|使用|用|读取?|参考|套用|沿用|调用|访问))[^。！？，；,;\n]{0,16}(?:偏好|记忆|可可龙|历史资料|上下文|资料库|知识库|coclon)/iu.test(text)
