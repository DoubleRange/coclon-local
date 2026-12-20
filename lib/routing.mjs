import {guessScene,personalTypes,sensitive} from './classify.mjs'

const fold=s=>s.normalize('NFKC').trim().toLowerCase()
const cleanName=value=>typeof value==='string' && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,39}$/u.test(value) &&
  !sensitive(value) && !/^(?:通用|默认|日常|当前项目|本项目|这个项目|项目|未分类|未知|null|none|default|src|docs?|test|temp|projects?|desktop|downloads|work|workspace|documents)$/iu.test(value)
const fallback=id=>({id,reason:'inbox'})

// No project catalogue or path is included in model requests. Compare the
// suggested name, scene and local folder against owner-created projects here.
export function routeProject(projects,inbox,{body,subtype,scenes=[],folders=[],hint='',prior}){
  if(personalTypes.includes(subtype))return fallback(inbox)
  if(prior && ['folder','text','ambiguous'].includes(prior.reason))return prior
  const options=projects.filter(p=>p.id!==inbox||p.name!=='日常')
  const exact=name=>options.find(p=>fold(p.name)===fold(name))
  for(const folder of folders){
    const match=exact(folder)
    if(match)return {id:match.id,reason:'folder'}
  }
  const text=fold(body.slice(0,2400))
  const matches=options.filter(p=>p.name.length>=2 && text.includes(fold(p.name)))
  if(matches.length===1)return {id:matches[0].id,reason:'text'}
  if(matches.length>1)return {id:inbox,reason:'ambiguous'}
  if(cleanName(hint)){
    const match=exact(hint)
    if(match)return {id:match.id,reason:'model'}
  }
  if(prior?.suggestion)return prior
  const quoted=body.match(/(?:项目|课题|计划)\s*[「“《]([^」”》\n]{2,40})[」”》]|[「“《]([^」”》\n]{2,40})[」”》]\s*(?:项目|课题|计划)/u)
  const explicit=quoted?.[1]||quoted?.[2]
  const suggestion=cleanName(explicit)?explicit:cleanName(hint)&&text.includes(fold(hint)) &&
    /项目|课题|代号/.test(text)?hint:''
  if(suggestion)return {id:inbox,reason:'suggestion',suggestion}
  if(folders.length>1 && cleanName(folders.at(-2)))return {id:inbox,reason:'suggestion',suggestion:folders.at(-2)}
  const related=options.filter(p=>scenes.some(s=>s===guessScene(p.name)||fold(s)===fold(p.name)))
  if(related.length===1)return {id:related[0].id,reason:'scene'}
  return fallback(inbox)
}
