import assert from 'node:assert/strict'
import { test } from 'node:test'
import { androidSignal } from '../server/android-signal.ts'
const now = Date.now()
const event = { id: '1'.repeat(64), thread: '2'.repeat(64), at: now, kind: 'pickup', app: 'parcel' }
test('安卓通知仅接受严格的事件枚举，拒绝原文和过期线索', () => {
  for (const extra of [
    { text: '私人文字' },
    { at: now + 100 },
    { at: now - 86400001 },
    { kind: 'exec' },
    { thread: 'bad' },
    { app: 'test' }
  ]) {
    assert.equal(androidSignal({ ...event, ...extra }, now), undefined)
  }
  const f = androidSignal(event, now)!
  assert.equal(f.kind, 'request')
  assert.equal(f.source, '安卓通知')
  assert.ok(!JSON.stringify(f).includes(event.thread))
  const close = androidSignal({ ...event, id: '3'.repeat(64), kind: 'delivered' }, now)!
  assert.equal(f.thread, close.thread)
  assert.equal(close.kind, 'closed')
  assert.notEqual(f.id, close.id)
  assert.notEqual(f.thread, androidSignal({ ...event, app: 'chat' }, now)?.thread)
})
