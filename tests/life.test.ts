import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Concerns } from '../server/concerns.ts'
import { Patrol } from '../server/patrol.ts'
import { actionable, type PatrolHost } from '../server/patrol-host.ts'
import type { Item } from '../server/domain.ts'

test('牵挂跨重启合并通知，夜间延后，稍后跟进和完成不重复通知', () => {
  const db = new DatabaseSync(':memory:')
  const box = new Concerns(db)
  const due = new Date(2026, 11, 25, 23).getTime()
  const now = new Date(2026, 11, 26, 8).getTime()
  for (const title of ['等回复', '记承诺']) box.add({ title, due, cadence: 'once', kind: 'follow' })
  let sent = 0
  const notify = () => {
    sent++
  }
  box.tick(due, notify)
  assert.equal(sent, 0)
  box.tick(now, notify)
  new Concerns(db).tick(now + 1, notify)
  assert.equal(sent, 1)
  const [a, b] = box.list()
  box.act({ id: a.id, rev: a.rev, action: 'later' }, now)
  assert.throws(() => box.act({ id: a.id, rev: a.rev, action: 'done' }, now))
  box.act({ id: b.id, rev: b.rev, action: 'done' }, now)
  box.tick(now + 3599999, notify)
  assert.equal(sent, 1)
  box.tick(now + 3600000, notify)
  assert.equal(sent, 2)
  for (const { id, rev } of box.list()) box.act({ id, rev, action: 'forget' })
  assert.deepEqual(box.list(), [])
})

test('日常约定跳过错过的周期，推迟不改变下次约定', () => {
  const box = new Concerns(new DatabaseSync(':memory:'))
  const due = new Date(2026, 11, 4, 9).getTime()
  const now = new Date(2026, 11, 19, 10).getTime()
  const { id } = box.add({ title: '整理照片', due, cadence: 'weekly', kind: 'routine' })
  box.act({ id, rev: 1, action: 'later' }, now)
  box.act({ id, rev: 2, action: 'done' }, now + 3600000)
  assert.equal(box.list()[0].due, new Date(2026, 11, 25, 9).getTime())
  assert.equal(box.list()[0].count, 1)
})

test('影响门槛过滤低优先级、罕见输入和缺少用户后果的提议', () => {
  const normal = {
    title: '丢失交付',
    impact: 'lost_work',
    consequence: '用户无法拿到已验收文件',
    frequency: 'normal'
  } as const
  assert.ok(actionable(normal))
  assert.ok(!actionable({ ...normal, impact: 'minor' }))
  assert.ok(!actionable({ ...normal, title: '希腊文词尾搜索匹配' }))
  assert.ok(!actionable({ ...normal, frequency: 'rare' }))
  assert.ok(!actionable({ ...normal, consequence: ' ' }))
})

test('自主写回接力跨重启，3 轮后静默，外部提交再唤醒', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const items: Item[] = []
  const input = {
    root: '/project',
    fingerprint: 'a'.repeat(64),
    apply: true,
    repeat: true,
    audit: true,
    chain: true
  }
  const info = { ...input, identity: 'identity', branch: 'main', digest: 'v1' }
  const calls: string[] = []
  const host = {
    engine: { db: new DatabaseSync(':memory:'), list: () => items },
    inspect: () => info,
    busy: () => false,
    async check() {
      calls.push(info.digest)
      return {
        kind: 'confirmed',
        source: 'audit',
        submit(patrolId: string) {
          const id = info.digest
          items.push({
            id,
            status: 'queued',
            project: { discovery: { patrolId, digest: id, source: 'audit' } }
          } as Item)
          return id
        }
      }
    }
  } as unknown as PatrolHost
  let queue = new Patrol(host)
  for (const k of ['apply', 'audit', 'repeat'])
    assert.throws(() => queue.start({ ...input, [k]: false }))
  queue.start(input)
  for (let n = 1; n <= 3; n++) {
    queue.tick()
    await new Promise((resolve) => setImmediate(resolve))
    const i = items[n - 1]
    assert.equal(queue.list()[0].round, n)
    i.status = 'passed'
    info.digest = 'v' + (n + 1)
    Object.assign(i.project!, { applied: true, artifact: info.digest })
    queue.tick()
    queue.close()
    queue = new Patrol(host)
  }
  for (const digest of ['v4', 'v3', 'v2', 'v1', 'v5']) {
    info.digest = digest
    t.mock.timers.tick(60000)
    queue.tick()
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.deepEqual(calls, ['v1', 'v2', 'v3', 'v5'])
  assert.equal(queue.list()[0].round, 1)
  assert.equal(queue.list()[0].active, true)
})

test('个人草稿只在单次明确授权后临近到期准备，跨重启和推迟不重复', () => {
  const db = new DatabaseSync(':memory:')
  const c = new Concerns(db)
  const due = Date.now() + 3600000
  const spec = { title: '报名', due, kind: 'follow', cadence: 'once' }
  c.add(spec)
  assert.throws(() => c.add({ ...spec, autoDraft: true, cadence: 'daily' }))
  const { id } = c.add({ ...spec, autoDraft: true })
  const done = c.add({ ...spec, autoDraft: true })
  c.act({ ...done, rev: 1, action: 'done' })
  const ids: string[] = []
  const capture = (item: { id: string }) => {
    ids.push(item.id)
    return 'draft'
  }
  c.prepare(due - 1800001, capture)
  assert.deepEqual(ids, [])
  c.prepare(due - 1800000, capture)
  const restarted = new Concerns(db)
  restarted.act({ id, rev: 1, action: 'later' }, due)
  restarted.prepare(due + 3600000, capture)
  assert.deepEqual(ids, [id])
  assert.equal(restarted.list().find((i) => i.id === id)?.draftId, 'draft')
})
