import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost, ScanResult } from '../server/patrol-host.ts'

const input = { root: '/mock/app', fingerprint: 'a'.repeat(64), audit: false, apply: false, repeat: false }
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function setup() {
  const info = { ...input, identity: 'original', branch: 'main', digest: 'one' }
  const items: Array<{
    id: string
    status: string
    project: { discovery: { patrolId: string; digest: string; source: 'suite' } }
  }> = []
  const engine = { db: new DatabaseSync(':memory:'), paused: false, list: () => items }
  const checks: Array<{ digest: string; audit: boolean; signal: AbortSignal }> = []
  const submissions: Array<{ patrolId: string; apply: boolean; attempt: number }> = []
  const host = {
    engine,
    inspect: () => info,
    busy: () => false,
    async check(_root: string, digest: string, audit: boolean, signal: AbortSignal): Promise<ScanResult> {
      const attempt = checks.push({ digest, audit, signal })
      return {
        kind: 'confirmed', source: 'suite', note: 'private output',
        submit(patrolId, apply) {
          submissions.push({ patrolId, apply, attempt })
          const id = 'item-' + submissions.length
          items.push({ id, status: 'queued', project: { discovery: { patrolId, digest, source: 'suite' } } })
          return id
        }
      }
    }
  }
  const open = () => new Patrol(host as unknown as PatrolHost)
  return { open, patrol: open(), info, engine, host, checks, submissions, items }
}

for (const { reason, expected, title } of [
  { reason: 'pause', expected: ['one', 'one'], title: '暂停取消检查后重新检查，只提交第二次确认' },
  { reason: 'busy', expected: ['one'], title: '宿主繁忙时保留已完成的确认，空闲后只提交一次' },
  { reason: 'change', expected: ['one', 'two'], title: '检查中版本变化，丢弃旧确认并只提交新版本' },
  { reason: 'pausedAfterCheck', expected: ['one'], title: '检查完成时全局暂停但未取消，恢复后复用确认' }
]) {
  test(title, async t => {
    const { patrol, engine, host, info, checks, submissions, items } = setup()
    t.after(() => engine.db.close())
    const { id } = patrol.start(input)
    patrol.tick()
    if (reason === 'pause') {
      engine.paused = true
      patrol.tick()
      assert.ok(checks[0].signal.aborted)
      engine.paused = false
    } else if (reason === 'busy') host.busy = () => true
    else if (reason === 'pausedAfterCheck') engine.paused = true
    else info.digest = 'two'
    await flush()
    if (reason === 'busy' || reason === 'pausedAfterCheck') {
      patrol.tick()
      await flush()
    }
    assert.equal(checks.length, 1)
    assert.equal(checks[0].signal.aborted, reason === 'pause')
    assert.equal(submissions.length, 0)
    assert.equal(patrol.list()[0].status, 'queued')
    engine.paused = false
    host.busy = () => false
    patrol.tick()
    await flush()
    patrol.tick()
    await flush()
    assert.deepEqual(checks.map(c => [c.digest, c.audit]), expected.map(digest => [digest, false]))
    assert.deepEqual(submissions, [{ patrolId: id, apply: false, attempt: expected.length }])
    assert.equal(items[0].project.discovery.digest, info.digest)
    assert.equal(patrol.list()[0].status, 'tracking')
    assert.equal(patrol.list()[0].source, 'suite')
    assert.doesNotMatch(JSON.stringify(patrol.list()), /private output/)
    patrol.stop(id)
    assert.deepEqual(patrol.list()[0].links, ['item-1'])
    assert.equal(items[0].status, 'queued')
  })
}

test('繁忙期间换版只提交新确认，重启回退不重查旧摘要，后续新版本仍能立项', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { patrol, open, host, info, checks, submissions, items, engine } = setup()
  t.after(() => engine.db.close())
  const { id } = patrol.start({ ...input, repeat: true })
  patrol.tick()
  host.busy = () => true
  await flush()
  info.digest = 'two'
  patrol.tick()
  assert.deepEqual(submissions, [])
  assert.equal(checks.length, 1)
  host.busy = () => false
  patrol.tick()
  await flush()
  assert.deepEqual(submissions, [{ patrolId: id, apply: false, attempt: 2 }])
  assert.equal(items[0].project.discovery.digest, 'two')
  items[0].status = 'passed'
  patrol.tick()
  patrol.close()

  const resumed = open()
  info.digest = 'one'
  t.mock.timers.tick(60_000)
  resumed.tick()
  await flush()
  assert.deepEqual(checks.map(c => c.digest), ['one', 'two'])
  assert.equal(submissions.length, 1)
  info.digest = 'three'
  t.mock.timers.tick(60_000)
  resumed.tick()
  await flush()
  assert.deepEqual(checks.map(c => c.digest), ['one', 'two', 'three'])
  assert.deepEqual(items.map(i => i.project.discovery.digest), ['two', 'three'])
  assert.deepEqual(resumed.list()[0].links, ['item-1', 'item-2'])
})

test('重启后同路径目录被替换，旧授权失效且不调用检查', () => {
  const { patrol, open, info, checks, engine } = setup()
  patrol.start(input)
  patrol.close()
  info.identity = 'replacement'
  const resumed = open()
  resumed.tick()
  assert.equal(checks.length, 0)
  assert.equal(resumed.list()[0].active, false)
  assert.match(resumed.list()[0].note, /重新识别/)
  engine.db.close()
})

test('重启排除错误关联并重排中断检查，持续模式保留历次入口', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { patrol, open, items, info, checks, submissions, engine } = setup()
  const { id } = patrol.start({ ...input, repeat: true })
  patrol.tick()
  patrol.close()
  assert.ok(checks[0].signal.aborted)
  for (const [patrolId, digest] of [[id, 'other'], ['other', 'one']]) {
    items.push({ id: digest, status: 'passed', project: { discovery: { patrolId, digest, source: 'suite' } } })
  }
  const resumed = open()
  assert.equal(resumed.list()[0].status, 'queued')
  resumed.tick()
  await flush()
  assert.equal(submissions.length, 1)
  assert.deepEqual(resumed.list()[0].links, ['item-1'])
  info.digest = 'two'
  t.mock.timers.tick(60_000)
  resumed.tick()
  assert.equal(checks.length, 2)
  items[2].status = 'passed'
  resumed.tick()
  resumed.close()
  const next = open()
  t.mock.timers.tick(60_000)
  next.tick()
  await flush()
  assert.deepEqual(next.list()[0].links, ['item-1', 'item-2'])
  assert.equal(next.list()[0].itemId, 'item-2')
  engine.db.close()
})
