import {guessScene,personalTypes,sensitive} from './classify.mjs'

const fold=s=>s.normalize('NFKC').trim().toLowerCase()
const cleanName=value=>typeof value==='string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,39}$/u.test(value) &&
  !sensitive(value) && !/^(?:通用|默认|日常|当前项目|本项目|这个项目|项目|未分类|未知|null|none|default|src|docs?|test|temp|projects?|desktop|downloads|work|workspace|documents)$/iu.test(value)
const fallback=id=>({id,reason:'inbox'})
// Only accept a name between an explicit action and a project noun.
// Reject deictic/generic objects, lists and task descriptions. This is a
// reviewable suggestion even if the provider leaves project empty.
function namedTarget(text) {
  const targets=[...text.matchAll(/(?:^|[，,。；;\s]|以后|今后|往后|每次|下次)(?:请|帮我)?(?:整理|参与|负责|跟进|推进|针对|关于|在|为)([\p{L}\p{N}_.-]{2,18}?)(?:项目|课题)(?=[的里中时上，。；,;\s]|$)/gu)]
  if(targets.length!==1 || (text.match(/项目|课题/gu)||[]).length!==1)return ''
  const name=targets[0][1]
  if(!cleanName(name) || /^(?:这|那|每|有|所|多|各|别|某|其他|其它|当前|我的|本次|本地|相关|不同|全部|最近|一个|两个|任何|新的|以后|今后|我们|自己)|的|以及|或者|和|项目|课题|帮我|整理|一下|这些|那些/u.test(name))return ''
  return name
}

// No project catalogue or path is included in model requests. Compare the
// suggested name, scene and local folder against owner-created projects here.
export function routeProject(projects,inbox,{body,subtype,scenes=[],folders=[],hint='',prior}){
  if(personalTypes.includes(subtype))return fallback(inbox)
  const options=projects.filter(p=>p.id!==inbox||p.name!=='日常')
  const exact=name=>options.find(p=>fold(p.name)===fold(name))
  const text=fold(body.slice(0,2400))
  // Some providers include the generic noun in a name. Keep an exact
  // owner-defined name intact, otherwise normalize it to the short name.
  if(typeof hint==='string' && hint.length<=48){
    hint=hint.trim().replace(/^[「《“](.+)[」》”]$/u,'$1')
    const short=hint.replace(/(?:项目|课题)$/u,'')
    if(cleanName(short) && !exact(hint))hint=short
  }
  // A grounded model choice can disambiguate two named projects or a
  // working directory shared with a different project.
  if(cleanName(hint) && text.includes(fold(hint))){
    const match=exact(hint)
    if(match)return {id:match.id,reason:'model'}
  }
  if(prior && ['folder','text','ambiguous'].includes(prior.reason))return prior
  for(const folder of folders){
    const match=exact(folder)
    if(match)return {id:match.id,reason:'folder'}
  }
  const matches=options.filter(p=>p.name.length>=2 && text.includes(fold(p.name)))
  if(matches.length===1)return {id:matches[0].id,reason:'text'}
  if(matches.length>1)return {id:inbox,reason:'ambiguous'}
  if(cleanName(hint)){
    const match=exact(hint)
    if(match)return {id:match.id,reason:'model'}
  }
  if(prior?.suggestion)return prior
  const quoted=body.match(/(?:项目|课题|计划)\s*[「“《]([^」”》\n]{2,40})[」”》]|[「“《]([^」”》\n]{2,40})[」”》]\s*(?:项目|课题|计划)/u)
  const explicit=quoted?.[1]||quoted?.[2]||namedTarget(body)
  const suggestion=cleanName(explicit)?explicit:cleanName(hint)&&text.includes(fold(hint)) &&
    /项目|课题|代号/.test(text)?hint:''
  if(suggestion)return {id:inbox,reason:'suggestion',suggestion}
  if(folders.length>1 && cleanName(folders.at(-2)))return {id:inbox,reason:'suggestion',suggestion:folders.at(-2)}
  const related=options.filter(p=>scenes.some(s=>s===guessScene(p.name)||fold(s)===fold(p.name)))
  if(related.length===1)return {id:related[0].id,reason:'scene'}
  return fallback(inbox)
}
