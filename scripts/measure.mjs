import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fromPrompt,subtypes,guessScene,personalTypes } from '../lib/classify.mjs'
const files = process.argv.slice(2)
const sets = files.length ? files : ['experience-v1','experience-holdout','experience-final','experience-audit','experience-independent']
let positive=0,negative=0,fp=0,hit=0,types=0,scenes=0
let misses=[], hashes={}
for (const file of sets) {
  const source=readFileSync('test/fixtures/'+file+'.tsv','utf8')
  hashes[file]=createHash('sha256').update(source).digest('hex')
  const inputs=source.split(/\r?\n/).filter(s=>s && !s.startsWith('#'))
  for (const [index,line] of inputs.entries()) {
    const [type,scene,text]=line.split('|')
    if(!text || !type || !scene) throw new Error('不完整的样本')
    const result=fromPrompt(text)
    // This fixed suite measures the historical *topic* signal, not the
    // model's open-ended scene selection. See decisions.test.mjs for that.
    const actual=result?.subtype||'-'
    const context=result && !personalTypes.includes(actual) && actual!=='decision' ? guessScene(result.body)||'-' : '-'
    if(type==='-') {
      negative++
      if(result)fp++
    } else {
      positive++
      if(result){
        hit++
        if(type===actual && Object.hasOwn(subtypes[result.kind],type))types++
        if(context===scene)scenes++
      }
    }
    if(actual!==type || context!==scene)misses.push({file,index:index+1,expect:type+'|'+scene,got:actual+'|'+context,text})
  }
}
const precision=hit/(hit+fp||1), recall=hit/positive
const score=precision*7+recall*5+types/positive*5+scenes/positive*3
const details={positive,negative,hit,fp,types,scenes,precision,recall,score,hashes,misses}
mkdirSync('.local/check',{recursive:true})
writeFileSync('.local/check/measure.json',JSON.stringify(details,null,2))
console.log({positive,negative,hit,fp,types,scenes,precision,recall,score})
for(const m of misses)console.log(m.index,m.expect,'=>',m.got,m.text)
