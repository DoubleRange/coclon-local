import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {contextModel} from '../lib/context-model.mjs'

function sandbox(t){
  const root=mkdtempSync(join(tmpdir(),'coclon-similarity-'))
  const model=contextModel(root)
  t.after(()=>{
    model.stop()
    rmSync(root,{recursive:true,force:true,maxRetries:4})
  })
  return {root,model}
}

test('vectors are optional, leave an empty profile untouched and fail closed on invalid input',async t=>{
  const {root,model}=sandbox(t)
  assert.equal(model.available,false)
  assert.deepEqual(await model.score('正文',[]),[])
  for(const [query,texts] of [['分类',['标题']],[' ',['标题']],['查询',undefined],
      ['查询',[null]],['查询',Array(65).fill('句子')]]){
    assert.equal(await model.score(query,texts),null)
  }
  assert.deepEqual(readdirSync(root),[])
})

test('incomplete local installation never blocks a fallback lookup',async t=>{
  const {root,model}=sandbox(t)
  mkdirSync(join(root,'venv','Scripts'),{recursive:true})
  for(const file of ['model_quint8_avx2.onnx','tokenizer.json'])writeFileSync(join(root,file),'')
  assert.equal(model.available,false)
  assert.equal(await model.score('办理入住',['酒店入住时间']),null)
  model.stop()
  model.stop()
})
