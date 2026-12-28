import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import type { CarePort } from '../server/care-host.ts'
import { Initiative } from '../server/initiative.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))
const interval = 900_000
const result = { files: 2, bytes: 65, skipped: 3 }
const sample = (free: number) => ({ free, total: 100 })

function setup(t: TestContext, ...values: number[]) {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const calls = { samples: 0, compact: 0, reviews: [] as Parameters<CarePort['review']>[] }
  const port: CarePort = {
    db, paused: () => false,
    async sample() {
      calls.samples++
      return { ...sample(values.shift()!), path: 'private' }
    },
    async compact() {
      calls.compact++
      return { ...result, path: 'private' }
    },
    review(...args) {
      calls.reviews.push(args)
      return 'item-' + calls.reviews.length
    }
  }
  let service = new Initiative(port)
  return {
    port, calls,
    get service() { return service },
    restart() {
      service.close()
      service = new Initiative(port)
    },
    async advance(ms = interval) {
      now += ms
      service.tick()
      await flush()
    }
  }
}

test('默认关闭、暂停、周期、边界、跨重启跟进及新事件', async t => {
  const f = setup(t, 10, 9, 11, 8, 12, 5, 15)
  const { calls, port } = f
  await f.advance(0)
  port.paused = () => true
  f.service.enable(true)
  await f.advance(0)
  assert.equal(calls.samples, 0)
  port.paused = () => false
  await f.advance(0)
  assert.equal(calls.samples, 1)
  assert.equal(calls.compact, 0)
  f.restart()
  await f.advance(interval - 1)
  assert.equal(calls.samples, 1)
  await f.advance(1)
  const state = f.service.state()
  assert.equal(state.pressure, true)
  assert.equal(state.nextCheckAt, 2 * interval)
  assert.deepEqual(calls.reviews, [[state.history[0].id, sample(9), sample(11), result]])
  assert.doesNotMatch(JSON.stringify(state), /private/)
  f.restart()
  await f.advance()
  const first = f.service.state().history[0]
  assert.equal(first.itemId, 'item-1')
  assert.deepEqual(first.after, sample(11))
  assert.deepEqual(first.result, result)
  assert.deepEqual(f.service.state().last, sample(8))
  assert.equal(calls.compact, 1)
  assert.equal(calls.reviews.length, 1)
  await f.advance()
  assert.equal(f.service.state().pressure, false)
  await f.advance()
  assert.equal(calls.compact, 2)
  assert.equal(calls.reviews.length, 2)
  assert.notEqual(calls.reviews[0][0], calls.reviews[1][0])
  assert.deepEqual(f.service.state().history.map(e => e.recoveredAt), [4 * interval, 3 * interval])
  f.service.enable(false)
  f.restart()
  await f.advance()
  assert.equal(calls.samples, 7)
})

test('互斥，停用后重新启用也丢弃旧采样', async t => {
  const f = setup(t, 50)
  const original = f.port.sample
  let finish!: (value: ReturnType<typeof sample>) => void
  let started = 0
  f.port.sample = () => new Promise(resolve => { started++; finish = resolve })
  f.service.enable(true)
  assert.equal(started, 1)
  await f.advance()
  assert.equal(started, 1)
  f.service.enable(false)
  f.port.sample = original
  f.service.enable(true)
  assert.equal(f.calls.samples, 0)
  finish(sample(1))
  await flush()
  assert.equal(f.calls.compact, 0)
  assert.deepEqual(f.service.state().last, sample(50))
})

for (const close of [true, false]) {
  test((close ? '关闭' : '停用') + '取消优化，迟到结果不复查，重启不重做', async t => {
    const f = setup(t, 1, 2)
    let finish!: (value: typeof result) => void
    let signal!: AbortSignal
    f.port.compact = s => new Promise(resolve => { signal = s; finish = resolve; f.calls.compact++ })
    f.service.enable(true)
    await flush()
    if (close) f.service.close()
    else f.service.enable(false)
    assert.ok(signal.aborted)
    finish(result)
    await flush()
    assert.equal(f.calls.samples, 1)
    f.restart()
    f.service.enable(true)
    await f.advance()
    assert.equal(f.calls.compact, 1)
    assert.equal(f.calls.reviews.length, 0)
  })
}

test('复查失败可在重启后补采，复盘异常不泄露也不重试', async t => {
  const f = setup(t, 2, -1, 7, 6)
  let reviews = 0
  f.port.review = () => { reviews++; throw Error('private') }
  f.service.enable(true)
  await flush()
  assert.match(f.service.state().status, /复查失败/)
  assert.equal(reviews, 0)
  f.restart()
  await f.advance()
  assert.equal(reviews, 1)
  assert.match(f.service.state().status, /复盘/)
  assert.doesNotMatch(JSON.stringify(f.service.state()), /private/)
  f.restart()
  await f.advance()
  assert.equal(reviews, 1)
  assert.equal(f.calls.compact, 1)
})

test('同步采样异常按周期等待，整理失败后低位只采样', async t => {
  const f = setup(t, 1, 2)
  const original = f.port.sample
  f.port.sample = () => { throw Error('private') }
  f.service.enable(true)
  await flush()
  assert.match(f.service.state().status, /无法读取/)
  assert.doesNotMatch(JSON.stringify(f.service.state()), /private/)
  f.port.sample = original
  f.port.compact = () => { f.calls.compact++; throw Error('private') }
  await f.advance(1)
  assert.equal(f.calls.samples, 0)
  await f.advance()
  assert.match(f.service.state().status, /失败/)
  await f.advance()
  assert.equal(f.calls.compact, 1)
  assert.equal(f.calls.reviews.length, 0)
})

test("复查中停用，迟到读数无效，重新启用以新读数完成首次验证", async t => {
  const f = setup(t, 3, 12)
  const original = f.port.sample
  let finish!: (value: ReturnType<typeof sample>) => void
  f.port.sample = () => {
    f.port.sample = () => new Promise(resolve => { finish = resolve })
    return original()
  }
  f.service.enable(true)
  await flush()
  f.service.enable(false)
  finish(sample(90))
  await flush()
  assert.equal(f.calls.reviews.length, 0)
  assert.deepEqual(f.service.state().last, sample(3))
  f.restart()
  f.port.sample = original
  f.service.enable(true)
  await flush()
  assert.equal(f.calls.compact, 1)
  assert.deepEqual(f.calls.reviews, [[f.service.state().history[0].id, sample(3), sample(12), result]])
  assert.equal(f.service.state().pressure, false)
})

function blockWrites(db: DatabaseSync) {
  db.exec(`CREATE TRIGGER reject_write BEFORE INSERT ON initiative
    BEGIN SELECT RAISE(ABORT, 'private'); END`)
  return () => db.exec('DROP TRIGGER reject_write')
}

test('停用保存失败仍隔离迟到低空间采样，恢复写入后重启保持停用', async t => {
  const f = setup(t, 15)
  const original = f.port.sample
  let finish!: (value: ReturnType<typeof sample>) => void
  f.port.sample = () => new Promise(resolve => { f.calls.samples++; finish = resolve })
  f.service.enable(true)
  const restore = blockWrites(f.port.db)
  f.service.enable(false)
  const state = f.service.state()
  assert.equal(state.enabled, false)
  assert.equal(state.nextCheckAt, null)
  assert.match(state.status, /停用.*保存/)
  assert.doesNotMatch(JSON.stringify(state), /private/)
  restore()
  f.port.sample = original
  finish(sample(1))
  await flush()
  await f.advance()
  assert.equal(f.service.state().last, undefined)
  f.restart()
  await f.advance()
  assert.equal(f.service.state().enabled, false)
  assert.deepEqual(f.calls, { samples: 1, compact: 0, reviews: [] })
  f.service.enable(true)
  await flush()
  assert.deepEqual(f.service.state().last, sample(15))
})

test('停用保存失败也立即取消整理，重新启用不接受旧结果', async t => {
  const f = setup(t, 1, 12)
  let signal!: AbortSignal
  let finish!: (value: typeof result) => void
  f.port.compact = s => new Promise(resolve => { signal = s; finish = resolve })
  f.service.enable(true)
  await flush()
  const restore = blockWrites(f.port.db)
  f.service.enable(false)
  assert.ok(signal.aborted)
  restore()
  f.service.enable(true)
  finish(result)
  await flush()
  assert.equal(f.calls.samples, 2)
  assert.equal(f.service.state().history[0].result, undefined)
  assert.equal(f.calls.reviews.length, 0)
  assert.equal(f.service.state().pressure, false)
})

test('启用保存失败不启动采样，需再次明确启用', async t => {
  const f = setup(t, 30)
  const restore = blockWrites(f.port.db)
  f.service.enable(true)
  restore()
  await f.advance()
  assert.equal(f.service.state().enabled, false)
  assert.match(f.service.state().status, /启用.*保存/)
  assert.equal(f.calls.samples, 0)
  f.service.enable(true)
  await flush()
  assert.equal(f.calls.samples, 1)
})
