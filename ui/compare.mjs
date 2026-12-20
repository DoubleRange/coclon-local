import { diffArrays } from '../vendor/diff/index.mjs'

const words = new Intl.Segmenter('zh', { granularity:'word' })
const tokens = text => Array.from(words.segment(text), part => part.segment)

// Return text segments, never HTML. Keep the complete before/after readable
// when inline diffing would be too expensive for the review page.
export function compare(before, after) {
  if (before === after) return [{ value:after }]
  if (before.length + after.length <= 16000) {
    const changes = diffArrays(tokens(before), tokens(after), { maxEditLength:250, timeout:35 })
    if (changes) return changes.map(part => ({ ...part, value:part.value.join('') }))
  }
  return [{ removed:true, value:before }, { added:true, value:after }]
}
