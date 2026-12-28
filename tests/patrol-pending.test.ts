import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost, ScanResult } from '../server/patrol-host.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

async function pending(t: TestContext, repeat: boolean) {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const info = { root: '/mock/app', fingerprint: 'a'.repeat(64), identity: 'original', branch: 'main', digest: 'one' }
  const items: { id: string; status: string; project: { discovery: { patrolId: string; digest: string; source: string } } }[] = []
  const checks: string[] = []
  const submissions: string[] = []
  const host = {
    engine: { db, paused: false, list: () => items },
    inspect: () => info,
    busy: () => false,
    async check(_root: string, digest: string, audit: boolean, signal: AbortSignal): Promise<ScanResult> {
      checks.push(digest)
      if (digest === 'two') return { kind: 'clean', note: 'private' }
      return {
        kind: 'confirmed', source: 'suite', note: 'private',
        submit(patrolId, apply) {
          signal.throwIfAborted()
          assert.equal(audit, false)
          assert.equal(apply, false)
          submissions.push(patrolId)
          items.push({ id: 'item', status: 'queued', project: { discovery: { patrolId, digest, source: 'suite' } } })
          return 'item'
        }
      }
    }
  }
  const open = () => new Patrol(host as unknown as PatrolHost)
  const patrol = open()
  const { id } = patrol.start({ root: info.root, fingerprint: info.fingerprint, repeat, audit: false, apply: false })
  patrol.tick()
  host.busy = () => true
  await flush()
  patrol.tick()
  assert.equal(patrol.list()[0].status, 'queued')
  assert.deepEqual(submissions, [])
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM patrols').all()), /private/)
  host.busy = () => false
  return { id, patrol, open, checks, submissions, items, info }
}

test('显式单次巡检在繁忙期间完成，恢复后复用确认，仅提交一次并跟踪到终态', async t => {
  const { patrol, checks, submissions, items, id } = await pending(t, false)
  patrol.tick()
  await flush()
  patrol.tick()
  assert.deepEqual(checks, ['one'])
  assert.deepEqual(submissions, [id])
  assert.equal(patrol.list()[0].status, 'tracking')
  items[0].status = 'passed'
  patrol.tick()
  assert.equal(patrol.list()[0].active, false)
})

for (const repeat of [false, true]) {
  test('重启时待提交确认已失效，不再检查相同内容 · ' + (repeat ? '持续' : '单次'), async t => {
    const { patrol, open, checks, submissions, info } = await pending(t, repeat)
    patrol.close()
    const resumed = open()
    resumed.tick()
    await flush()
    assert.deepEqual(checks, ['one'])
    assert.deepEqual(submissions, [])
    const record = resumed.list()[0]
    assert.equal(record.status, 'blocked')
    assert.match(record.note, /重启/)
    assert.equal(record.active, repeat)
    t.mock.timers.tick(60_000)
    resumed.tick()
    await flush()
    assert.deepEqual(checks, ['one'])
    info.digest = 'two'
    t.mock.timers.tick(60_000)
    resumed.tick()
    await flush()
    assert.deepEqual(checks, repeat ? ['one', 'two'] : ['one'])
  })
}

test('引擎已立项而巡检仍保存待提交状态，重启时按巡检和摘要恢复关联', async t => {
  const { patrol, open, id, items, checks, submissions } = await pending(t, false)
  patrol.close()
  for (const digest of ['other', 'one']) {
    items.push({ id: digest, status: 'queued', project: { discovery: { patrolId: id, digest, source: 'suite' } } })
  }
  const resumed = open()
  resumed.tick()
  await flush()
  assert.deepEqual(checks, ['one'])
  assert.deepEqual(submissions, [])
  assert.deepEqual(resumed.list()[0].links, ['one'])
  items[1].status = 'passed'
  resumed.tick()
  assert.equal(resumed.list()[0].status, 'passed')
  assert.equal(resumed.list()[0].active, false)
})
