import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as flush } from 'node:timers/promises'
import { effortFor } from '../server/codex.ts'
import { projectPrompt, recurringReviewFiles } from '../server/project-run.ts'
import { Engine } from '../server/engine.ts'
import type { Item } from '../server/domain.ts'
import { repairWait, retryWait, windowWait } from '../server/continuation.ts'

const minute = 60_000
const day = 1440 * minute
const start = 2 * day + 1234

function fixture(t: TestContext) {
  const path = 'file:continuation?mode=memory&cache=shared'
  const keeper = new DatabaseSync(path)
  const calls: Item[] = []
  const clock = { now: start }
  const runner = {
    async run(i: Item) {
      calls.push(i)
      throw Error('Codex 请求限流')
    }
  }
  function open() {
    const engine = new Engine(path, runner, process.cwd())
    engine.now = () => clock.now
    engine.projects!.run = runner.run
    return engine
  }
  let engine = open()
  t.after(() => {
    engine.db.close()
    keeper.close()
  })
  const item = engine.create({ title: '测试项目', goal: '修复错误', criteria: ['测试通过'] }, 'local')
  item.project = {
    config: {
      root: 'fixture',
      command: 'test',
      fingerprint: '0'.repeat(64),
      apply: false,
      continuous: true
    },
    branch: 'main',
    identity: 'fixture',
    baseDigest: '',
    base: '',
    snapshot: '',
    tests: [],
    history: [],
    completed: [],
    repairing: false,
    ready: false,
    files: []
  }
  engine.save(item, '模拟项目')
  return {
    engine,
    item,
    clock,
    calls,
    restart() {
      engine.db.close()
      engine = open()
      return engine
    }
  }
}

test('附加窗口按倒数第 N 次调用滑动，边界放行', (t) => {
  const { item } = fixture(t)
  const starts = [start, start + 123, start + 456]
  assert.equal(windowWait(item, starts, start + 500), undefined)
  item.project!.config.pace = { calls: 2, minutes: 2 }
  const due = start + 123 + 2 * minute
  assert.equal(windowWait(item, starts, due - 1)?.due, due)
  assert.equal(windowWait(item, starts, due), undefined)
})

test('真实限流退避跨重启仍有效，同日第 13 次到期只派发一次', async (t) => {
  const { engine, item, clock, calls, restart } = fixture(t)
  item.project!.config.pace = { calls: 1, minutes: 2 }
  engine.save(item, '开启节流')
  for (let n = 1; n <= 12; n++) {
    engine.tick()
    await flush()
    const saved = engine.get(item.id)
    assert.equal(saved.wait?.kind, 'provider')
    assert.equal(saved.errors, 0)
    assert.ok(saved.due > clock.now)
    clock.now = saved.due - 1
    engine.tick()
    assert.equal(calls.length, n)
    clock.now++
  }
  const next = restart()
  assert.equal(next.get(item.id).wait?.kind, 'provider')
  assert.ok(clock.now < start + day)
  clock.now--
  next.tick()
  assert.equal(calls.length, 12)
  clock.now++
  next.tick()
  next.tick()
  await flush()
  next.tick()
  assert.equal(calls.length, 13)
  assert.ok(calls.every((i) => i.id === item.id && i.stage === 'plan' && !i.wait))
  assert.equal(next.get(item.id).runs, 13)
})

test('第三次失败保留证据，暂停期间不返工，恢复后按原阶段执行', async (t) => {
  const { engine, item, clock, calls } = fixture(t)
  item.project!.repairing = true
  for (let n = 1; n <= 3; n++) {
    engine.projectRepair(item, '断言失败 ' + n)
    if (n < 3) assert.equal(item.wait, undefined)
  }
  assert.equal(item.wait?.kind, 'repair')
  assert.equal(item.decision, undefined)
  assert.ok(item.due > start)
  const paused = engine.action(item.id, item.rev, 'pause')
  clock.now = item.due
  engine.tick()
  assert.equal(calls.length, 0)
  engine.action(item.id, paused.rev, 'resume')
  engine.tick()
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].stage, 'work')
  assert.equal(calls[0].feedback, '断言失败 3')
  const delay = (repairs: number) => repairWait({ ...item, repairs }, start)!.due - start
  assert.ok(delay(4) > delay(3))
  assert.equal(delay(1000), 60 * minute)
})

test('额度不足自动等待，普通故障沿用重试上限，旧项目保留三次后提问', (t) => {
  const { engine, item } = fixture(t)
  assert.equal(retryWait(item, 'Codex 额度不足', start)?.kind, 'provider')
  for (let n = 0; n < 3; n++) engine.error(item, 'Codex 连接超时')
  assert.equal(item.status, 'blocked')
  delete item.project!.config.continuous
  assert.equal(retryWait(item, 'Codex 请求限流', start), undefined)
  item.repairs = 2
  engine.projectRepair(item, '断言失败')
  assert.equal(item.status, 'decision')
  assert.ok(item.decision)
})

test('升级解除旧日限，复用原阶段和计数，附加节流仍然生效', async (t) => {
  const { engine, item, restart, calls, clock } = fixture(t)
  item.project!.config.pace = { calls: 1, minutes: 2 }
  item.runs = 12
  item.repairs = 4
  item.stage = 'work'
  item.due = start + day
  item.wait = { kind: 'quota', reason: '24 小时调用已达上限', due: item.due }
  engine.save(item, '旧等待')
  engine.db.prepare('INSERT INTO attempts(id,item,stage,started,ended) VALUES(?,?,?,?,?)')
    .run('last', item.id, 'work', start, start)
  const next = restart()
  next.tick()
  assert.equal(next.get(item.id).due, start + 2 * minute)
  assert.equal(calls.length, 0)
  clock.now += 2 * minute
  next.tick()
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].runs, 13)
  assert.equal(calls[0].stage, 'work')
  assert.equal(calls[0].repairs, 4)
})

test('升级保留暂停，旧版只有到期时间的记录重新排队，迁移幂等', (t) => {
  const { engine, item, restart } = fixture(t)
  item.status = 'paused'
  item.due = start + day
  item.wait = { kind: 'quota', reason: '24 小时调用已达上限', due: item.due }
  engine.save(item, '已暂停')
  const old = engine.create(item.spec, 'legacy')
  old.due = start + day
  engine.save(old, '24 小时调用已达上限，到期自动继续')
  const next = restart()
  assert.equal(next.get(item.id).status, 'paused')
  assert.equal(next.get(item.id).wait, undefined)
  assert.equal(next.get(old.id).due, 0)
  const rev = next.get(old.id).rev
  assert.equal(restart().get(old.id).rev, rev)
})

test('返工时同时保留被拒副本的原因、历史评审反例、环境排除项和长期标准', (t) => {
  const { item } = fixture(t)
  item.stage = 'work'
  item.project!.repairing = true
  item.project!.excluded = ['tests/host.test.ts 仅在宿主机运行']
  item.project!.standards = ['兼容旧数据']
  item.feedback = '工作目录包含符号链接'
  item.results.push({
    text: 'patch',
    sha: 'x',
    time: start,
    checks: [
      { label: '复测', ok: true, detail: '不应作为评审意见传递' },
      { label: '评审', ok: false, detail: '某个反例导致报告截断' }
    ]
  })
  const message = projectPrompt(item)
  for (const part of [item.feedback, '某个反例导致报告截断', 'tests/host.test.ts', '兼容旧数据'])
    assert.ok(message.includes(part))
  assert.ok(!message.includes('不应作为评审意见传递'))
})

test('有独立复测增量的驳回只等五分钟，重启保留原起点，普通失败不缩短等待', (t) => {
  const { item, restart, engine } = fixture(t)
  item.repairs = 6
  item.feedback = '评审 · 仍有反例'
  item.project!.tests = [9, 10].map((n) => ({
    output: 'ℹ pass ' + n + '\nℹ fail 0\n',
    elapsed: 100,
    classification: 'passed',
    ok: true,
    code: 0
  }))
  item.results = ['a', 'b'].map((sha) => ({
    sha, text: sha, time: start,
    checks: [
      { label: '复测', ok: true, detail: 'ok' },
      { label: '评审', ok: false, detail: '仍有反例' }
    ]
  }))
  const duration = () => (repairWait(item, start)!.due - start) / minute
  assert.equal(duration(), 5)
  item.due = start + 40 * minute
  item.wait = { kind: 'repair', due: item.due, reason: '退避' }
  engine.save(item, '退避，到期自动继续')
  assert.equal(restart().get(item.id).due, start + 5 * minute)
  assert.equal(restart().get(item.id).due, start + 5 * minute)
  item.results[1].sha = 'a'
  assert.equal(duration(), 40)
  item.results[1].sha = 'b'
  item.feedback = '工作目录包含符号链接'
  assert.equal(duration(), 40)
  item.feedback = '评审 · 仍有反例'
  item.project!.tests[1].output = 'ℹ pass 9'
  assert.equal(duration(), 40)
})

test('仅长程项目多次返工的开发会话提高推理强度', (t) => {
  const { item } = fixture(t)
  item.stage = 'work'
  item.repairs = 2
  assert.equal(effortFor(item), 'low')
  item.repairs++
  assert.equal(effortFor(item), 'high')
  assert.equal(effortFor({ ...item, stage: 'review' }), 'low')
  assert.equal(effortFor({ ...item, project: undefined }), 'low')
  item.project!.config.continuous = false
  assert.equal(effortFor(item), 'low')
})

test('只聚合最近三轮共同提及的候选文件，不把通过意见当作失败', (t) => {
  const { item } = fixture(t)
  item.project!.files = ['util.ts', 'other.ts']
  item.project!.repairing = true
  item.stage = 'work'
  for (let n = 0; n < 3; n++) {
    item.results.push({
      text: '', sha: String(n), time: start,
      checks: [
        { label: '测试', ok: true, detail: '' },
        { label: '评审', ok: false, detail: 'util.ts 输入异常，outside.ts' },
        { label: '附加项', ok: true, detail: 'other.ts 通过' }
      ]
    })
  }
  assert.deepEqual(recurringReviewFiles(item), ['util.ts'])
  assert.match(projectPrompt(item), /组合测试矩阵/)
  item.results[1].checks[1].ok = true
  assert.deepEqual(recurringReviewFiles(item), [])
})
