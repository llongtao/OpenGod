import test from 'node:test'
import assert from 'node:assert/strict'
import { usageOf } from '../server/meter.ts'
test('exact numeric usage only, cache overlaps input and reasoning included in Codex output', () => {
  const usage = {
    input_tokens: 120,
    cached_input_tokens: 80,
    output_tokens: 41,
    reasoning_output_tokens: 21
  }
  assert.deepEqual(usageOf('codex', { type: 'turn.completed', usage }), {
    input: 120,
    output: 41,
    cached: 80,
    thinking: 21,
    total: 161
  })
  assert.equal(usageOf('codex', { type: 'item.completed', usage }), undefined)
  assert.deepEqual(
    usageOf('gemini', {
      usage: {
        input_tokens: 12,
        output_tokens: 3,
        thinking_tokens: 2,
        cache_read_tokens: 5,
        total_tokens: 17
      },
      response: 'private'
    }),
    { input: 12, output: 3, thinking: 2, cached: 5, total: 17 }
  )
  assert.deepEqual(usageOf('devin', { usage: { input_tokens: 10, output_tokens: 5 } }), {
    input: 10,
    output: 5,
    thinking: 0,
    cached: 0,
    total: 15
  })
})
test('missing and malformed usage stay unknown', () => {
  for (const data of [
    {},
    null,
    { usage: {} },
    { usage: { total_tokens: 0 } },
    { usage: { input_tokens: 2, output_tokens: -1 } },
    { usage: { input_tokens: '3', output_tokens: 1 } },
    { usage: { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 2 } },
    { usage: { input_tokens: 10, output_tokens: 1, cached_input_tokens: -2 } }
  ])
    assert.equal(usageOf('devin', data), undefined)
})
