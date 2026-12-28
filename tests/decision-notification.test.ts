import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as flush } from 'node:timers/promises'
import { Engine } from '../server/engine.ts'
import { notifyDecision } from '../server/decision-notification.ts'
import { Fake } from './fake.ts'

const spec = { title: '内部项目', goal: '整理报告', criteria: ['包含结论'] }
const choice = {
  question: '使用哪个范围？',
  options: [
    { label: '全量', impact: '完整' },
    { label: '抽样', impact: '更快' }
  ],
  recommended: 0,
  reason: '覆盖完整'
}
const plan = { ...choice, steps: ['整理'] }

test('规划决策提交后异步提醒，重复保存、暂停恢复和重启均不补发', async (t) => {
  const path = 'file:decision-restart?mode=memory&cache=shared'
  // 独立连接在两个引擎实例之间保留数据库，并读取已提交的卡片。
  const reader = new DatabaseSync(path)
  t.after(() => reader.close())
  const seen: unknown[] = []
  const open = () => new Engine(path, new Fake(), undefined, () => {
    seen.push(reader.prepare("SELECT json_extract(data,'$.decision.id') AS card FROM items").get()?.card)
  })
  const first = open()
  const item = first.create(spec, 'plan')
  first.tx(() => {
    first.accept(item, plan)
    first.save(item, '更新记录')
  })
  assert.deepEqual(seen, [])
  await flush()
  const card = first.get(item.id).decision!.id
  assert.deepEqual(seen, [card])
  first.db.close()

  const next = open()
  t.after(() => next.db.close())
  next.tick()
  const saved = next.get(item.id)
  assert.equal(saved.decision?.id, card)
  next.save(saved, '再次保存')
  const paused = next.action(item.id, next.get(item.id).rev, 'pause')
  assert.equal(next.action(item.id, paused.rev, 'resume').status, 'decision')
  await flush()
  assert.deepEqual(seen, [card])
})

test('事务回滚不提醒，后续成功提交仍可提醒', async (t) => {
  const send = t.mock.fn(() => {})
  const engine = new Engine(':memory:', new Fake(), undefined, send)
  t.after(() => engine.db.close())
  const { id } = engine.create(spec, 'rollback')
  assert.throws(() => engine.tx(() => {
    engine.accept(engine.get(id), plan)
    throw Error('模拟回滚')
  }), /模拟回滚/)
  await flush()
  assert.equal(engine.get(id).decision, undefined)
  assert.equal(send.mock.callCount(), 0)
  engine.tx(() => engine.accept(engine.get(id), plan))
  await flush()
  assert.equal(send.mock.callCount(), 1)
})

test('同一事项规划、开发取舍及连续验收失败各生成一张新卡，每卡一次', async (t) => {
  const send = t.mock.fn(() => {})
  const engine = new Engine(':memory:', new Fake(), undefined, send)
  t.after(() => engine.db.close())
  const item = engine.create(spec, 'project')
  item.project = {
    config: { root: 'fixture', command: 'test', fingerprint: '0'.repeat(64), apply: false },
    branch: 'main', identity: 'fixture', baseDigest: '', base: '', snapshot: '',
    tests: [], history: [], completed: [], repairing: false, ready: false, files: []
  }
  engine.accept(item, { reply: plan, baseline: { ok: true, code: 0, output: '', elapsed: 1 } })
  await flush()
  assert.equal(send.mock.callCount(), 1)
  const work = engine.answer(item.id, item.decision!.id, 0)
  engine.tx(() => engine.accept(work, { report: { ...choice, summary: '' } }))
  await flush()
  assert.equal(send.mock.callCount(), 2)
  const repair = engine.answer(item.id, work.decision!.id, 0)
  for (let n = 1; n <= 3; n++) {
    engine.tx(() => engine.projectRepair(repair, '验收失败'))
    await flush()
    assert.equal(send.mock.callCount(), n === 3 ? 3 : 2)
  }
  assert.equal(engine.get(item.id).status, 'decision')
  assert.equal(new Set([item, work, repair].map(i => i.decision!.id)).size, 3)
})

for (const mode of ['同步异常', '异步拒绝']) {
  test('发送器' + mode + '不影响保存及答复', async (t) => {
    const send = t.mock.fn(() => {
      if (mode === '同步异常') throw Error(mode)
      return Promise.reject(Error(mode))
    })
    const engine = new Engine(':memory:', new Fake(), undefined, send)
    t.after(() => engine.db.close())
    const item = engine.create(spec, mode)
    engine.tx(() => engine.accept(item, plan))
    await flush()
    assert.equal(send.mock.callCount(), 1)
    const saved = engine.get(item.id)
    assert.equal(saved.status, 'decision')
    assert.equal(engine.answer(item.id, saved.decision!.id, 0).status, 'queued')
  })
}

test('仅 macOS 执行固定通知命令，系统命令失败时安全返回', async () => {
  const calls: unknown[][] = []
  const run = async (...args: unknown[]) => {
    calls.push(args)
    throw Error('通知不可用')
  }
  await notifyDecision('linux', run)
  assert.deepEqual(calls, [])
  await notifyDecision('darwin', run)
  assert.deepEqual(calls, [[
    '/usr/bin/osascript',
    ['-e', 'display notification "有事项待决策，请打开 OpenGod 处理。" with title "OpenGod"'],
    { timeout: 5000 }
  ]])
})
