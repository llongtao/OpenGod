import test from 'node:test'
import assert from 'node:assert/strict'
import { eventLimit, providerLimit } from '../server/codex.ts'

test('受限的 CLI 返回可续跑信号，正文和普通错误不会被当作限额', () => {
  assert.equal(
    eventLimit(JSON.stringify({ type: 'turn.failed', error: { code: 'usage_limit_reached' } })),
    'Codex 额度不足'
  )
  assert.equal(
    eventLimit(JSON.stringify({ type: 'error', message: 'Rate limit reached' })),
    'Codex 请求限流'
  )
  assert.equal(
    eventLimit(JSON.stringify({ type: 'item.completed', item: { text: 'usage limit' } })),
    undefined
  )
  assert.equal(eventLimit('{not JSON}'), undefined)
  assert.equal(providerLimit('error: unexpected status 429 Too Many Requests'), 'Codex 请求限流')
  assert.equal(providerLimit('You have exceeded your current quota'), 'Codex 额度不足')
  assert.equal(providerLimit('Permission denied'), undefined)
  assert.equal(providerLimit('401 invalid login'), undefined)
})
