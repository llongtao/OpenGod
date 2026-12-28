import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Team, priority } from '../server/team.ts'
import { availability, devinBalance } from '../server/team-cli.ts'
import type { Item } from '../server/domain.ts'
import { Engine } from '../server/engine.ts'
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'opengod-quota-'))
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return new Team(db, dir)
}
const task: Item = {
  created: 0,
  updated: 0,
  rev: 1,
  status: 'running',
  plan: [],
  runs: 1,
  repairs: 0,
  due: 0,
  note: '',
  feedback: '',
  results: [],
  events: [],
  id: 'a',
  origin: '手动协作',
  stage: 'plan',
  attempt: 'abc',
  errors: 0,
  spec: { title: '制作 PPT', goal: '示例', criteria: [] }
}
test('provider metadata must positively identify the included route', () => {
  const devin = (cost_tier: string, model_uid = 'swe-2-1-medium') =>
    availability('devin', { families: [{ variants: [{ cost_tier, model_uid }] }] })
  assert.equal(devin('Free').ready, true)
  assert.equal(devin('Free', 'unknown').ready, false)
  assert.equal(devin('Low').ready, false)
  const gemini = (a: number, b: number) =>
    availability('gemini', {
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', remaining_fraction: a },
                { id: 'gemini-5h', remaining_fraction: b }
              ]
            }
          ]
        }
      }
    })
  assert.equal(gemini(0.95, 0.2).remaining, 20)
  assert.equal(gemini(0.9, 0.01).ready, false)
  assert.throws(() => gemini(0.4, 1.25))
  const plan = {
    planType: 'plus',
    primary: { usedPercent: 20 },
    credits: { unlimited: false, hasCredits: false }
  }
  assert.equal(availability('codex', plan).ready, true)
  assert.equal(availability('codex', { ...plan, secondary: { usedPercent: 99 } }).ready, false)
  assert.equal(
    availability('codex', { ...plan, credits: { unlimited: false, hasCredits: true } }).ready,
    false
  )
  assert.equal(availability('codex', { ...plan, credits: null }).ready, false)
})
test('routing preserves consent boundaries and independent review including retries', () => {
  assert.equal(priority(task)[0], 'devin')
  const work = { ...task, stage: 'work' as const }
  assert.equal(priority(work)[0], 'gemini')
  assert.equal(priority({ ...work, spec: { ...task.spec, title: '整理清单' } })[0], 'devin')
  for (const item of [
    { ...task, origin: '手动交代' },
    { ...task, origin: '桌面通知' },
    { ...task, project: {} as Item['project'] },
    { ...task, spec: { ...task.spec, source: 'x' } }
  ])
    assert.deepEqual(priority(item), ['codex'])
  for (const author of ['codex', 'gemini', 'devin'] as const)
    for (const errors of [0, 1, 2]) {
      const route = priority({ ...task, stage: 'review', errors }, author)
      assert.equal(route.includes(author), false)
      assert.equal(route.length, 2)
    }
})
test('meter counts actual starts once, unknown usage stays unknown, disabled means no new records', (t) => {
  const team = fixture(t)
  const meter = { input: 20, output: 5, cached: 6, thinking: 2, total: 25 }
  const record = team.begin('1', 'codex')
  record?.(meter)
  record?.(meter)
  team.begin('2', 'devin')
  const pending = team.begin('3', 'gemini')
  team.set('metering', false)
  const before = team.state().providers
  assert.equal(before[0].usage?.calls, 1)
  assert.equal(before[0].usage?.total, 25)
  assert.equal(before[1].usage?.total, null)
  team.begin('4', 'devin')?.(meter)
  pending?.(meter)
  assert.deepEqual(team.state().providers, before)
  team.set('automatic', true)
  const restart = new Team(team.db, team.root)
  assert.equal(restart.automatic, true)
  assert.equal(restart.metering, false)
  team.set('metering', true)
  pending?.(meter)
  assert.deepEqual(team.state().providers, before)
  team.begin('5', 'gemini')?.(meter)
  assert.equal(team.state().providers[2].usage?.total, 25)
})
test('no verified quota means no agent starts, with delayed wakeup', async (t) => {
  const team = fixture(t)
  team.set('automatic', true)
  const seen: string[] = []
  team.check = async (p) => {
    seen.push(p)
    return { at: Date.now(), detail: '', ready: false }
  }
  const fail = () => assert.fail('unexpected start')
  await assert.rejects(team.run(task, new AbortController().signal, fail, fail), /暂无可核实/)
  assert.deepEqual(seen, ['devin', 'gemini', 'codex'])
  const engine = new Engine(':memory:', { run: fail })
  const i = engine.create(task.spec, 'test', '手动协作')
  engine.error(i, '暂无可核实的订阅或免费额度')
  assert.equal(i.status, 'queued')
  assert.equal(i.wait?.kind, 'provider')
  assert.ok(i.due > Date.now())
  engine.db.close()
})
test('third party unavailable falls back to verified subscription and records handoff without token tracking', async (t) => {
  const team = fixture(t)
  team.set('automatic', true)
  team.set('metering', false)
  team.check = async (p) => ({ at: Date.now(), detail: '', ready: p === 'codex' })
  let starts = 0
  const result = await team.run(
    task,
    new AbortController().signal,
    () => starts++,
    async (start) => {
      start(1000)
      return 'ok'
    }
  )
  assert.equal(result, 'ok')
  assert.equal(starts, 1)
  assert.equal(team.db.prepare('SELECT provider FROM handoffs').get()?.provider, 'codex')
  assert.equal(team.db.prepare('SELECT COUNT(*) AS n FROM consumption').get()?.n, 0)
})
test('a valid retry resets the next stage route and error budget in storage', () => {
  const engine = new Engine(':memory:', {
    run: async () => {
      throw Error()
    }
  })
  const i = engine.create(task.spec, 'stages', '手动协作')
  i.errors = 1
  engine.accept(i, { steps: ['编写文稿'], question: '', options: [], reason: '', recommended: 0 })
  const work = engine.get(i.id)
  assert.equal(work.errors, 0)
  assert.equal(priority(work)[0], 'gemini')
  work.errors = 1
  engine.accept(work, { content: '候选' })
  const review = engine.get(i.id)
  assert.equal(review.errors, 0)
  assert.equal(priority(review, 'gemini')[0], 'codex')
  engine.db.close()
})

test('Devin terminal reports require both explicit used percentages', () => {
  assert.deepEqual(devinBalance('Daily ■■■ 0% used · resets in 3h Weekly ■■■ 15.5% used'), {
    daily: 0,
    weekly: 15.5
  })
  for (const line of [
    'Daily 11% used',
    'Weekly 10% remaining',
    'Daily 101% used Weekly 20% used',
    'Daily 0% remaining Weekly 100% remaining'
  ])
    assert.equal(devinBalance(line), undefined)
})
test('individual agent choices survive restart and refresh skips disabled clients', async (t) => {
  const team = fixture(t)
  assert.deepEqual(
    team.state().providers.map((p) => p.enabled),
    [true, true, true]
  )
  team.set('automatic', true)
  team.set('devin', false)
  team.set('codex', false)
  const restored = new Team(team.db, team.root)
  assert.deepEqual(
    restored.state().providers.map((p) => p.enabled),
    [false, false, true]
  )
  const seen: string[] = []
  restored.check = async (p) => {
    seen.push(p)
    return { ready: false, at: Date.now(), detail: '' }
  }
  await restored.refresh()
  assert.deepEqual(seen, ['gemini'])
  assert.equal(restored.hold(task), undefined)
  for (const origin of ['手动交代', '桌面通知', '我的牵挂', '本地项目'])
    assert.match(restored.hold({ ...task, origin })!, /需要 Codex/)
  restored.set('automatic', false)
  assert.match(restored.hold(task)!, /需要 Codex/)
  assert.equal(restored.metering, true)
})
test('routing honors every subset across planning, work, retries and independent review', () => {
  const all = ['devin', 'gemini', 'codex'] as const
  for (let mask = 0; mask < 8; mask++) {
    const allowed = all.filter((_, n) => mask & (1 << n))
    for (const stage of ['plan', 'work', 'review'] as const)
      for (const errors of [0, 1, 2])
        for (const author of all) {
          const route = priority({ ...task, stage, errors }, author, allowed)
          const expected = allowed.filter(
            (p) => stage !== 'review' || allowed.length === 1 || p !== author
          )
          assert.deepEqual([...route].sort(), expected.sort())
          assert.deepEqual(
            priority({ ...task, origin: '我的牵挂', stage, errors }, author, allowed),
            allowed.includes('codex') ? ['codex'] : []
          )
        }
  }
})
test('switching off while probing quota prevents late launch, including source patrol', async (t) => {
  const { Codex } = await import('../server/codex.ts')
  const { z } = await import('zod')
  const team = fixture(t)
  const codex = new Codex(team.root)
  codex.team = team
  team.set('automatic', true)
  team.set('devin', false)
  team.set('gemini', false)
  const seen: string[] = []
  team.check = async (p) => {
    seen.push(p)
    team.set(p, false)
    return { ready: true, at: 1, detail: '' }
  }
  const noStart = () => assert.fail('disabled provider launched')
  const signal = new AbortController().signal
  await assert.rejects(team.run(task, signal, noStart, noStart), /已关闭/)
  assert.deepEqual(seen, ['codex'])
  team.set('codex', true)
  await assert.rejects(codex.discover('dry', z.string(), 'ignored', signal), /Codex 已关闭/)
  team.set('automatic', false)
  await assert.rejects(codex.discover('dry', z.string(), 'ignored', signal), /Codex 已关闭/)
  await assert.rejects(team.run(task, signal, noStart, noStart), /需要 Codex/)
  assert.deepEqual(seen, ['codex', 'codex'])
})
test('all disabled holds the queue without attempts and enabling resumes once', async (t) => {
  const team = fixture(t)
  team.set('automatic', true)
  for (const p of team.state().providers) team.set(p.id, false)
  let starts = 0
  const engine = new Engine(':memory:', {
    run: async () => {
      starts++
      return { steps: ['写作'], question: '', options: [], reason: '', recommended: 0 }
    }
  })
  engine.agentHold = (i) => team.hold(i)
  const i = engine.create(task.spec, 'toggle', '手动协作')
  engine.tick()
  const waiting = engine.get(i.id)
  assert.equal(waiting.status, 'queued')
  assert.match(waiting.note, /所有 Agent 已关闭/)
  engine.tick()
  assert.equal(engine.get(i.id).rev, waiting.rev)
  assert.equal(waiting.runs, 0)
  assert.equal(starts, 0)
  team.set('gemini', true)
  engine.tick()
  await new Promise((r) => setImmediate(r))
  assert.equal(starts, 1)
  assert.equal(engine.get(i.id).stage, 'work')
  engine.db.close()
})

test('per-item usage separates actual providers, missing token totals and unmetered calls',t=>{
 const team=fixture(t)
 team.db.exec("CREATE TABLE attempts(id TEXT PRIMARY KEY,item TEXT); INSERT INTO attempts VALUES('a','x'),('b','x'),('c','y'),('d','x')")
 team.begin('a','gemini')?.({input:3,output:4,cached:0,thinking:0,total:7})
 team.begin('b','devin')
 team.begin('c','devin')
 team.set('metering',false)
 team.begin('d','gemini')
 const result=team.itemUsage()
 assert.equal(result.x.calls,2)
 assert.equal(result.x.total,7)
 assert.equal(result.x.known,1)
 assert.equal(result.y.total,null)
 assert.deepEqual(result.x.providers.map(p=>[p.name,p.total]).sort(),[['Devin',null],['Gemini',7]])
})
