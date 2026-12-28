import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Sense } from '../server/sense.ts'
import { homeWorkbench, workbench } from '../web/workbench.ts'
import type { Item } from '../server/domain.ts'
import type { SensePort, Signal, SignalKind } from '../server/sense-host.ts'

const day = 86400000
const start = 100 * day
function fact(id: string, kind: SignalKind, age = 1, left?: number, thread = id): Signal {
  return {
    id,
    kind,
    thread,
    source: 'Gmail',
    title: id,
    detail: '摘要',
    at: start - age * day,
    due: left === undefined ? undefined : start + left * day
  }
}

function setup(...facts: Signal[]) {
  const calls: string[] = []
  const clock = { now: start, paused: false }
  const port: SensePort = {
    db: new DatabaseSync(':memory:'),
    now: () => clock.now,
    paused: () => clock.paused,
    snapshot: () => ({
      facts,
      sources: [{ source: 'Gmail', scanned: 50, kept: facts.length, syncedAt: start }]
    }),
    prepare(id) {
      calls.push(id)
      if (id === 'error') throw Error('private')
      return 'item-' + id
    }
  }
  return { port, facts, calls, clock, sense: new Sense(port) }
}

test('首页排除关联文字和动态，闭环、关闭和重启后仍隔离，完整列表可查', () => {
  const { sense, facts, port } = setup(
    fact('invite', 'invite'),
    fact('promise', 'pledge'),
    fact('renew', 'renewal', 1, 2)
  )
  sense.enable(true)
  sense.tick()
  const state = sense.state()
  const make = (id: string, updated: number): Item => ({
    id,
    updated,
    created: updated,
    status: 'queued',
    origin: 'web',
    rev: 1,
    spec: { title: id, goal: id, criteria: [] },
    stage: 'plan',
    plan: [],
    runs: 0,
    errors: 0,
    repairs: 0,
    due: 0,
    note: '',
    feedback: '',
    results: [],
    events: Array.from({ length: 6 }, (_, n) => ({ at: updated + n, message: id }))
  })
  const manual = make('manual', 1)
  const drafts = ['invite', 'promise', 'renew'].map((id) => make('item-' + id, 20))
  const all = [...drafts, manual]
  function check(snapshot: Parameters<typeof homeWorkbench>[1]) {
    const home = homeWorkbench(all, snapshot)
    assert.deepEqual(home.items, [manual])
    assert.deepEqual(home.recent, [manual])
    assert.deepEqual(
      home.events.map((e) => e.i.id),
      Array(6).fill('manual')
    )
    assert.deepEqual(home.active, [manual])
    assert.deepEqual(home.blocked, [])
    assert.deepEqual(home.pending, [])
    assert.deepEqual(home.done, [])
    return home.renewals.map((r) => r.id)
  }
  assert.deepEqual(check(state), ['renew'])
  assert.deepEqual(check({ items: state.items }), [])
  assert.deepEqual(homeWorkbench(drafts, state).recent, [])
  drafts[0].status = 'blocked'
  drafts[1].status = 'decision'
  drafts[2].status = 'passed'
  sense.feedback({ id: 'renew', action: 'done' })
  assert.deepEqual(check(sense.state()), [])
  facts.splice(0, facts.length, fact('reply', 'closed', 0, undefined, 'invite'))
  assert.deepEqual(check(sense.state()), [])
  sense.enable(false)
  assert.deepEqual(check(new Sense(port).state()), [])
  assert.deepEqual(workbench(all).blocked, [drafts[0]])
  assert.deepEqual(homeWorkbench(all).items, all)
})

test('默认关闭，暂停不准备，按时效和影响排序，首页只留续费', () => {
  const { sense, calls, clock, port } = setup(
    fact('meeting', 'meeting', 1, 2),
    fact('waiting', 'waiting', 2.1),
    fact('invite', 'invite', 29),
    fact('grant', 'grant', 4, 30),
    fact('renew', 'renewal', 1, 7),
    fact('promise', 'pledge', 1, 1),
    fact('birthday', 'birthday', 1, 3),
    fact('ending', 'ending', 1, 4),
    fact('expired', 'grant', 2, 0),
    fact('early', 'waiting', 2),
    fact('far', 'renewal', 1, 8),
    fact('old', 'invite', 31),
    fact('noise', 'other'),
    fact('unknown', 'renewal')
  )
  assert.equal(sense.state().enabled, false)
  sense.tick()
  sense.enable(true)
  clock.paused = true
  sense.tick()
  assert.deepEqual(calls, [])
  const state = sense.state()
  assert.deepEqual(state.sources, port.snapshot().sources)
  assert.equal(state.ignored, 6)
  assert.deepEqual(
    state.decisions.map((i) => i.id),
    ['renew']
  )
  assert.deepEqual(
    state.items.map((i) => i.id),
    ['promise', 'renew', 'grant', 'invite', 'waiting', 'meeting', 'birthday', 'ending']
  )
  assert.match(state.items[3].reason, /核实/)
  assert.equal(state.items[3].category, '访谈邀请')
  assert.ok(state.items.slice(-2).every((i) => i.observe))
  clock.paused = false
  sense.tick()
  assert.deepEqual(calls, ['promise', 'renew', 'grant'])
  clock.now += day
  sense.tick()
  assert.deepEqual(calls.slice(3), ['far', 'invite', 'waiting'])
  assert.ok(sense.state().items.some((i) => i.id === 'early'))
  clock.now += day
  sense.tick()
  assert.deepEqual(calls.slice(6), ['early'])
  assert.ok(!sense.state().items.some((i) => i.id === 'meeting'))
  sense.enable(false)
  assert.equal(new Sense(port).state().enabled, false)
})

test('有空余名额时只准备近期会议，生日与订阅结束仅观察', () => {
  const { sense, calls } = setup(
    fact('meeting', 'meeting', 1, 2),
    fact('birthday', 'birthday', 1, 1),
    fact('ending', 'ending', 1, 1)
  )
  sense.enable(true)
  sense.tick()
  assert.deepEqual(calls, ['meeting'])
  assert.deepEqual(sense.state().decisions, [])
  assert.equal(sense.state().items.filter((i) => i.status === '仅观察').length, 2)
})

test('乱序闭环、噪声替代、重复快照及重启回退，允许更新的承诺', () => {
  const old = fact('old', 'waiting', 5)
  const { sense, facts, port, calls } = setup(
    fact('reply', 'closed', 1, undefined, 'old'),
    old,
    fact('x', 'pledge', 2),
    fact('y', 'other', 1, undefined, 'x'),
    fact('z', 'pledge'),
    fact('z', 'pledge')
  )
  sense.enable(true)
  sense.tick()
  assert.deepEqual(calls, ['z'])
  assert.equal(sense.state().suppressed, 3)
  facts.splice(0, facts.length, old, fact('x', 'pledge', 2))
  const next = new Sense(port)
  next.tick()
  assert.deepEqual(next.state().items, [])
  facts.push(fact('new', 'pledge', 0, undefined, 'old'))
  next.tick()
  assert.deepEqual(calls, ['z', 'new'])
})

test('异常占用滚动额度，重启保留关联，边界释放后仍不重复', () => {
  const { sense, port, calls, clock, facts } = setup(fact('error', 'pledge'))
  sense.enable(true)
  sense.tick()
  clock.now += day / 2
  facts.push(...['a', 'b', 'c', 'd'].map((id) => fact(id, 'pledge')))
  const next = new Sense(port)
  next.tick()
  clock.now = start + day - 1
  next.tick()
  assert.deepEqual(calls, ['error', 'a', 'b'])
  const state = new Sense(port).state()
  assert.equal(state.items.find((i) => i.id === 'a')?.itemId, 'item-a')
  assert.equal(state.items.find((i) => i.id === 'error')?.status, '准备未确认')
  assert.doesNotMatch(JSON.stringify(state), /private/)
  clock.now++
  next.tick()
  assert.deepEqual(calls, ['error', 'a', 'b', 'c'])
  clock.now += day
  next.tick()
  assert.deepEqual(calls, ['error', 'a', 'b', 'c', 'd'])
})

test('同类抑制可在原信号消失后恢复，已处理只影响单条，有用保留关联', () => {
  const { sense, facts, calls, port } = setup(
    fact('a', 'renewal', 1, 2),
    fact('b', 'pledge'),
    fact('c', 'invite')
  )
  sense.enable(true)
  sense.state()
  assert.throws(() => sense.feedback({ id: 'missing', action: 'done' }))
  assert.throws(() => sense.feedback({ id: 'a', action: 'unknown' }))
  sense.feedback({ id: 'a', action: 'less' })
  sense.feedback({ id: 'b', action: 'done' })
  sense.feedback({ id: 'c', action: 'useful' })
  facts.shift()
  facts.push(fact('d', 'renewal', 1, 3), fact('e', 'pledge'))
  const next = new Sense(port)
  next.tick()
  assert.deepEqual(calls, ['e', 'c'])
  assert.deepEqual(next.state().decisions, [])
  assert.equal(next.state().suppressed, 2)
  assert.match(next.state().reflection, /有用 1/)
  assert.equal(next.state().feedback.length, 3)
  for (const id of ['a', 'b', 'c']) next.feedback({ id, action: 'restore' })
  const restored = new Sense(port)
  assert.deepEqual(restored.state().feedback, [])
  assert.deepEqual(
    restored.state().decisions.map((i) => i.id),
    ['d']
  )
  assert.ok(restored.state().items.some((i) => i.id === 'b'))
  restored.tick()
  assert.deepEqual(calls, ['e', 'c', 'd'])
})
