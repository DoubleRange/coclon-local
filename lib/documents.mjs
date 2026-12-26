import { personalTypes } from './classify.mjs'

// A short-lived lookup, not a second catalogue. A remote classifier cannot
// pick a document by ID. Require local evidence of a shared topic as well.
const norm = s => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
const grams = s => {
  const result = new Set()
  for(const term of s.normalize('NFKC').toLowerCase().split(/[\s\p{P}]+|以后|记住|每次|今后|请帮我|我希望|我认为|我喜欢|我曾经|曾经|改成|改为|另外|补充/gu)) {
    for(let i=1;i<term.length;i++) result.add(term.slice(i-1,i+1))
  }
  return result
}
function overlap(a,b){
  let count=0
  for(const word of a) if(b.has(word))count++
  return count
}
export function relatedDocument(rows,metadata,body) {
  const title=norm(metadata.title), input=grams(body)
  const personal=personalTypes.includes(metadata.subtype)
  const scenes=metadata.scenes.map(norm)
  const ranked=[]
  for(const row of rows) {
    const priorScenes=JSON.parse(row.scenes).map(norm)
    const sameScene=scenes.some(s=>priorScenes.includes(s))
    if(personalTypes.includes(row.subtype)!==personal ||
       (row.subtype==='decision')!==(metadata.subtype==='decision') ||
       (row.subtype==='reference')!==(metadata.subtype==='reference') ||
       (scenes.length && priorScenes.length && !sameScene))continue
    const priorTitle=norm(row.title), exact=title===priorTitle && title.length>=2
    const shared=overlap(input,grams(row.title+' '+row.preview))
    const topic=overlap(grams(metadata.title),grams(row.title))
    const direct=overlap(input,grams(row.title))
    // A provider can name a topic using a shorter phrase than the author
    // and assign a scene only on the second mention. Ground the phrase in
    // both inputs, not just the suggested title.
    const grounded=direct>=1 && shared>=3 && topic>=1
    // A scene on its own is too broad. Distinct topics often share one.
    if(!shared || (personal && !direct && shared<3) ||
       (!exact && !(grounded || direct>=2 || (topic>=2 && shared>=2) || (sameScene && shared>=4))))continue
    const score=(exact?10:0)+(sameScene?2:0)+Math.min(4,direct)+Math.min(4,topic)+Math.min(4,shared)
    ranked.push({...row,score})
  }
  ranked.sort((a,b)=>b.score-a.score)
  if(!ranked.length || ranked[1] && ranked[0].score-ranked[1].score<2)return null
  return ranked[0]
}
