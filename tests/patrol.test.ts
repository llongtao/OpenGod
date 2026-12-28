import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost, ScanResult } from '../server/patrol-host.ts'
import type { Item } from '../server/domain.ts'

const input = { root: '/mock/project', fingerprint: 'a'.repeat(64), audit: true, apply: true }
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function fixture() {
  const db = new DatabaseSync(':memory:')
  const items: Item[] = []
  const info = { ...input, identity: 'original', branch: 'main', digest: 'v1' }
  const engine = { db, list: () => items, paused: false }
  const confirmed: ScanResult = {
    kind: 'confirmed', source: 'audit', note: 'SECRET',
    submit(patrolId, apply) {
      assert.equal(apply, true)
      items.push({ id: 'issue', status: 'queued', project: {
        discovery: { patrolId, digest: info.digest, source: 'audit' }
      } } as Item)
      return 'issue'
    }
  }
  const host = {
    engine, inspect: () => info, busy: () => false, calls: 0,
    result: Promise.resolve<ScanResult>(confirmed),
    signal: undefined as AbortSignal | undefined,
    check(root: string, digest: string, audit: boolean, signal: AbortSignal) {
      assert.deepEqual([root, digest, audit], [input.root, info.digest, true])
      this.calls++
      this.signal = signal
      return this.result
    }
  }
  const open = () => new Patrol(host as unknown as PatrolHost)
  return { open, patrol: open(), host, info, items, confirmed }
}

test('严格授权、暂停和繁忙等待，单次巡检重启后跟踪到验收', async () => {
  const { patrol, host, open, items } = fixture()
  assert.throws(() => patrol.start({ ...input, extra: true }))
  assert.throws(() => patrol.start({ ...input, apply: 'false' }))
  assert.throws(() => patrol.start({ ...input, fingerprint: 'b'.repeat(64) }))
  patrol.start(input)
  assert.throws(() => patrol.start(input))
  patrol.close()
  const queued = open()
  host.engine.paused = true
  queued.tick()
  host.engine.paused = false
  host.busy = () => true
  queued.tick()
  assert.equal(host.calls, 0)
  host.busy = () => false
  queued.tick()
  queued.tick()
  await flush()
  assert.equal(items.length, 1)
  queued.close()
  const resumed = open()
  assert.equal(resumed.list()[0].itemId, 'issue')
  items[0].status = 'passed'
  resumed.tick()
  assert.equal(resumed.list()[0].active, false)
  assert.equal(host.calls, 1)
})

test('取消检查后迟到的确认无效，分支变化撤销授权', async () => {
  for (const stop of [true, false]) {
    const { patrol, host, info, items } = fixture()
    const { id } = patrol.start(input)
    patrol.tick()
    if (stop) {
      patrol.stop(id)
      assert.ok(host.signal?.aborted)
    } else info.branch = 'other'
    await flush()
    assert.equal(items.length, 0)
    assert.equal(patrol.list()[0].active, false)
  }
})

test('未证实、异常和正常均不立项，不返回原始内容', async () => {
  for (const kind of ['unverified', 'blocked', 'clean'] as const) {
    const { patrol, host, items } = fixture()
    host.result = Promise.resolve({ kind, note: 'SECRET' })
    patrol.start(input)
    patrol.tick()
    await flush()
    assert.equal(items.length, 0)
    assert.equal(patrol.list()[0].status, kind)
    assert.doesNotMatch(JSON.stringify(patrol.list()), /SECRET/)
  }
})

test('恢复已提交但尚未记录的事项，按分钟跳过原版及已写回版本', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { patrol, host, open, info, items, confirmed } = fixture()
  const { id } = patrol.start({ ...input, repeat: true })
  patrol.tick()
  if (confirmed.kind === 'confirmed') confirmed.submit(id, true)
  patrol.close()
  await flush()
  const resumed = open()
  assert.equal(resumed.list()[0].status, 'tracking')
  items[0].status = 'passed'
  Object.assign(items[0].project!, { applied: true, artifact: 'v2' })
  resumed.tick()
  for (const digest of ['v2', 'v1']) {
    info.digest = digest
    t.mock.timers.tick(60_000)
    resumed.tick()
  }
  info.digest = 'v3'
  t.mock.timers.tick(59_999)
  resumed.tick()
  assert.equal(host.calls, 1)
  t.mock.timers.tick(1)
  resumed.tick()
  await flush()
  assert.equal(host.calls, 2)
})
