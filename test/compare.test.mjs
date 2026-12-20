import test from 'node:test'
import assert from 'node:assert/strict'
import { compare } from '../ui/compare.mjs'

test('review can reconstruct both drafts with complete Chinese words, emoji and line breaks', () => {
  const before = '短片先用第一版的电子音转场。🎬\r\n<原文>'
  const after = '短片改用第二版的原声转场。🎬\n<改动>'
  const parts = compare(before,after)
  assert.equal(parts.filter(p => !p.added).map(p => p.value).join(''), before)
  assert.equal(parts.filter(p => !p.removed).map(p => p.value).join(''), after)
  assert.ok(parts.some(p => p.added && p.value.includes('原声')))
  assert.ok(parts.some(p => p.removed && p.value.includes('电子')))
  assert.ok(parts.every(p => p.value.isWellFormed()))
  assert.deepEqual(compare(before,before),[{value:before}])
})

test('large drafts use complete before and after without a costly inline diff', () => {
  const before = '声音'.repeat(5500)
  const after = '画面'.repeat(5500)
  assert.deepEqual(compare(before,after),[{removed:true,value:before},{added:true,value:after}])
})
