import test from 'node:test'
import assert from 'node:assert/strict'
import { summarizeLog } from '../web/diagnosis.ts'
import { Engine } from '../server/engine.ts'
import { Fake } from './fake.ts'
import { prompt } from '../server/domain.ts'

test('filtered network log summary never includes the raw log or filter', () => {
  const lines = [
    'other.invalid ENOTFOUND',
    ...Array(20).fill('demo.invalid:443 connect timed out secret=abc')
  ]
  assert.equal(summarizeLog(lines.join('\n'), 'DEMO.invalid'), '筛选后20 行，建连超时 20 行')
  assert.equal(
    summarizeLog('TLS handshake timeout\nread timeout\nECONNREFUSED', ''),
    '全部3 行，连接被拒 1 行，TLS 握手或证书异常 1 行，读取超时 1 行'
  )
})

test('read-only analysis stays out of ordinary history, learning and collaborative routing', (t) => {
  const engine = new Engine(':memory:', new Fake())
  t.after(() => engine.db.close())
  const input = {
    request: crypto.randomUUID(),
    mode: 'inspect',
    spec: { title: '查原因', goal: '合成日志统计' }
  }
  assert.equal(engine.dialogue.submit(engine, { ...input, collaborate: true }, true), undefined)
  const item = engine.dialogue.submit(engine, input, true)!
  assert.equal(item.origin, '手动交代')
  assert.equal(item.thread?.mode, 'talk')
  item.context = engine.dialogue.context(item, true)
  assert.deepEqual(item.context, { previous: [], preferences: [] })
  assert.match(prompt(item), /只读分析/)
  const next = engine.dialogue.submit(
    engine,
    { ...input, mode: 'talk', request: crypto.randomUUID() },
    false
  )!
  assert.deepEqual(engine.dialogue.context(next)?.previous, [])
})
