import { classify, declinesRecording, personalTypes, sensitive, subtypes } from './classify.mjs'

const safeText = (value,max) => typeof value==='string' && value.trim() && value.length<=max &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u.test(value) && !sensitive(value)

export function modelAllowed(text, background=false) {
  if (typeof text!=='string' || !text.trim() || text.length>(background?1400:16000) ||
      sensitive(text) || declinesRecording(text) || /(?:[A-Z]:[\\/]|\\\\|\/(?:home|Users|private|tmp)\/|file:\/\/)/iu.test(text)) return false
  return !background || !personalTypes.includes(classify(text).subtype)
}

// A provider is an untrusted annotator. It never gets an agent handle, sets
// sharing permissions, supplies a source, changes evidence, or rewrites text.
export function annotation(text, answer, background=false) {
  const invalid=()=>{throw Object.assign(new Error('模型返回的分类无效，请检查模型和服务格式。'),{statusCode:400})}
  if (!modelAllowed(text,background) || !answer || Array.isArray(answer) || typeof answer!=='object') invalid()
  const {subtype,title,scenes}=answer
  const kind=Object.keys(subtypes).find(k=>typeof subtype==='string' && Object.hasOwn(subtypes[k],subtype))
  if (!kind || !safeText(title,90) || !Array.isArray(scenes) || scenes.length>3 ||
    scenes.some(s=>!safeText(s,48) || declinesRecording(s) || /[，、,;；|\\/]/u.test(s))) invalid()
  const local=classify(text)
  // A direct self-identification has a narrower type than a general
  // personality inference, even if both would be private.
  if (local.subtype==='profile' && subtype!=='profile' && /我叫|我的(?:姓名|名字)/u.test(text))
    return {kind:local.kind,subtype:'profile',title:local.title,scenes:[]}
  if (personalTypes.includes(local.subtype) && !personalTypes.includes(subtype)) {
    return {kind:local.kind,subtype:local.subtype,title:local.title,scenes:[]}
  }
  if (local.subtype==='decision' && !personalTypes.includes(subtype)) {
    return {kind:local.kind,subtype:'decision',title:title.trim(),scenes:[]}
  }
  // A repeated output requirement is still a preference when it mentions
  // a project. An organizer cannot turn it into a one-off or a new skill.
  if (background && ['preference','taste'].includes(local.subtype) &&
      (kind==='skill' || (subtype==='decision' && /以后|每次|往后|今后|一律|从今/u.test(text)))) {
    return {kind:local.kind,subtype:local.subtype,title:title.trim(),scenes:local.scenes}
  }
  const tags=background && !scenes.length && ['taste','preference'].includes(subtype)?local.scenes:scenes
  return {kind,subtype,title:title.trim(),scenes:personalTypes.includes(subtype)?[]:[...new Set(tags.map(v=>v.trim()))]}
}
