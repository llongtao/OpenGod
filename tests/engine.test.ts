import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine, Conflict } from '../server/engine.ts'
import { scan } from '../server/inbox.ts'
import { Fake } from './fake.ts'
import { verify } from '../server/checks.ts'
import { hash } from '../server/domain.ts'
import type { Agent } from '../server/codex.ts'
const base = { title: '检查报告', goal: '只生成报告', criteria: ['写清结论'] }
const choice = {
  question: '范围？',
  options: [
    { label: '全量', impact: '全部' },
    { label: '部分', impact: '取样' }
  ]
}
const plan = { steps: ['检查'], question: '', options: [], recommended: 0, reason: '口径更完整' }
async function until(db: Engine, fn: () => boolean) {
  const end = Date.now() + 5000
  while (!fn() && Date.now() < end) {
    db.tick()
    await sleep(10)
  }
  assert.ok(fn(), JSON.stringify(db.list().map((i) => [i.status, i.note])))
}
test('one item can fail and repair while the other waits, both branches verify against original cases', async () => {
  for (const index of [0, 1]) {
    const db = new Engine(':memory:', new Fake())
    for (let n = 0; n < 10; n++) scan(db, 'examples/feedback')
    assert.equal(db.list().length, 2)
    const a = db.list().find((x) => !x.spec.choice)!.id,
      b = db.list().find((x) => x.spec.choice)!.id
    await until(db, () => db.get(a).status === 'passed' && db.get(b).status === 'decision')
    assert.equal(db.get(a).repairs, 1)
    assert.equal(db.get(a).results.length, 2)
    assert.ok(db.get(a).results[0].checks.some((c) => !c.ok))
    const d = db.get(b).decision!.id
    assert.throws(() => db.answer(b, 'obsolete', 0), Conflict)
    const rev = db.answer(b, d, index).rev
    assert.equal(db.answer(b, d, index).rev, rev)
    assert.throws(() => db.answer(b, d, 1 - index), Conflict)
    await until(db, () => db.get(b).status === 'passed')
    assert.equal(db.get(b).results.at(-1)?.checks.length, 5)
    assert.equal(db.get(b).runs, 3)
    db.db.close()
  }
})
test('natural-language plan can ask without a preset question, refusal stops the branch', async () => {
  const db = new Engine(':memory:', { run: async () => ({ ...plan, ...choice }) })
  const { id } = db.create(base, 'a')
  await until(db, () => db.get(id).status === 'decision')
  const item = db.get(id)
  db.action(id, item.rev, 'stop')
  assert.throws(() => db.answer(id, item.decision!.id, 0), Conflict)
  db.tick()
  assert.equal(db.get(id).runs, 1)
})
test('answer, attempts and pause survive shutdown before dispatch', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'opengod-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.sqlite')
  const first = new Engine(file, new Fake())
  const { id } = first.create({ ...base, choice }, 'once')
  await until(first, () => first.get(id).status === 'decision')
  const decision = first.get(id).decision!.id
  first.setPaused(true)
  first.answer(id, decision, 0)
  first.db.close()
  const db = new Engine(file, new Fake())
  db.tick()
  assert.equal(db.get(id).runs, 1)
  db.setPaused(false)
  await until(db, () => db.get(id).status === 'passed')
  assert.equal(db.get(id).runs, 3)
  assert.equal(db.get(id).decision?.answer, 0)
  assert.equal(db.answer(id, decision, 0).status, 'passed')
  db.db.close()
})
test('late completion cannot undo a pause or a newer attempt', async () => {
  let resolve!: (s: unknown) => void
  const db = new Engine(':memory:', { run: () => new Promise((r) => (resolve = r)) })
  const { id } = db.create(base, 'a')
  db.tick()
  const first = db.get(id)
  db.action(id, first.rev, 'pause')
  assert.throws(() => db.action(id, first.rev, 'resume'), Conflict)
  resolve(plan)
  await sleep(1)
  const paused = db.get(id)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.plan.length, 0)
  db.action(id, paused.rev, 'resume')
  db.tick()
  db.finish(id, first.attempt!, plan)
  assert.equal(db.get(id).stage, 'plan')
  resolve(plan)
  await sleep(1)
  assert.equal(db.get(id).stage, 'work')
})
test('unknown process is fenced, check after confirmed exit restores saved result once', () => {
  const db = new Engine(':memory:', {
    run: async () => {
      throw Error()
    },
    recover: () => plan
  })
  const i = db.create(base, 'a')
  i.status = 'running'
  i.attempt = 'lost'
  i.runs = 1
  db.save(i, '已派发')
  db.db
    .prepare('INSERT INTO attempts(id,item,stage,started,pid) VALUES(?,?,?,?,?)')
    .run('lost', i.id, 'plan', 0, process.pid)
  db.tick()
  db.tick()
  assert.equal(db.get(i.id).status, 'uncertain')
  assert.equal(db.get(i.id).runs, 1)
  db.db.exec('UPDATE attempts SET pid=2147483646')
  db.reconcile()
  db.reconcile()
  assert.equal(db.get(i.id).stage, 'work')
  assert.equal(db.get(i.id).runs, 1)
})
test('empty candidate and blind review without evidence cannot pass', async () => {
  let work = 0,
    review = 0
  const agent: Agent = {
    run: async (i) => {
      if (i.stage === 'plan') return plan
      if (i.stage === 'work') return { content: work++ ? '这是实际输出' : ' ' }
      review++
      return { checks: [{ ok: true, evidence: '' }] }
    }
  }
  const db = new Engine(':memory:', agent)
  let clock = 0
  db.now = () => clock
  const { id } = db.create(base, 'a')
  await until(db, () => {
    clock += 31000
    return db.get(id).status === 'blocked'
  })
  assert.equal(review, 3)
  assert.equal(db.get(id).repairs, 1)
  assert.equal(db.get(id).results[0].checks[0].ok, false)
})
test('negative review sends specific corrective evidence to the next attempt', async () => {
  const agent: Agent = {
    run: async (i) => {
      if (i.stage === 'plan') return plan
      if (i.stage === 'work') {
        if (i.results.length) assert.match(i.feedback, /补齐结论/)
        return { content: i.results.length ? '结论是 A' : '未完成' }
      }
      return {
        checks: [
          { ok: true, evidence: '有报告' },
          { ok: i.results.length > 1, evidence: i.results.length > 1 ? '结论是 A' : '补齐结论' }
        ]
      }
    }
  }
  const db = new Engine(':memory:', agent)
  const { id } = db.create(base, 'a')
  await until(db, () => db.get(id).status === 'passed')
  assert.equal(db.get(id).repairs, 1)
  assert.equal(db.get(id).runs, 5)
})
test('runtime isolates filesystem and interrupts infinite loops, catches input mutation', async () => {
  const db = new Engine(':memory:', new Fake())
  const item = db.create(
    { ...base, criteria: [], source: 'x=>0', cases: [{ input: [2], expected: 2, label: 'sample' }] },
    'test'
  )
  for (const code of ['x=>process.cwd()', 'x=>{while(true){}}', 'x=>x.pop()', 'x=>import("node:fs")']) {
    item.results = [{ text: code, sha: hash(code), time: 0, checks: [] }]
    const checks = await verify(item)
    assert.equal(checks[1].ok, false)
  }
})
test('past attempts remain recorded without imposing a daily ceiling', () => {
  const db = new Engine(':memory:', new Fake())
  db.now = () => 1000
  const i = db.create(base, 'a')
  for (let j = 0; j < 12; j++)
    db.db
      .prepare('INSERT INTO attempts(id,item,stage,started,ended) VALUES(?,?,?,?,?)')
      .run(j, i.id, 'work', 50, 99)
  db.tick()
  assert.equal(db.get(i.id).due, 0)
  assert.equal(db.active.size, 1)
  assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE item=?').get(i.id)?.n, 13)
})
test('feedback avoids links, invalid sources and duplicate imports over 72 hours', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'opengod-inbox-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = new Engine(':memory:', new Fake())
  writeFileSync(join(dir, 'ok.json'), JSON.stringify(base))
  symlinkSync(join(dir, 'ok.json'), join(dir, 'ignored.json'))
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ ...base, command: 'no' }))
  assert.deepEqual(scan(db, dir).issues, ['bad.json'])
  await until(db, () => db.list()[0].status === 'passed')
  const first = db.list()[0]
  db.now = () => first.created + 72 * 3600000
  scan(db, dir)
  db.tick()
  assert.equal(db.list().length, 1)
  assert.equal(db.list()[0].runs, 3)
  writeFileSync(join(dir, 'ok.json'), JSON.stringify({ ...base, goal: '不同内容' }))
  scan(db, dir)
  assert.equal(db.list().length, 2)
})
test('a request key cannot be reused with different content', () => {
  const db = new Engine(':memory:', new Fake())
  db.create(base, 'same')
  assert.throws(() => db.create({ ...base, goal: '改动' }, 'same'), Conflict)
})

test('a broken fixture is not reproduction evidence', async () => {
  const db = new Engine(':memory:', new Fake())
  const item = db.create(
    { ...base, criteria: [], source: 'not valid js', cases: [{ input: 1, expected: 1, label: 'case' }] },
    'invalid'
  )
  item.results.push({ text: 'x=>x', sha: hash('x=>x'), checks: [], time: 0 })
  const checks = await verify(item)
  assert.equal(checks[0].ok, false)
  assert.equal(checks[1].ok, true)
})
