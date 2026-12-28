import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../server/engine.ts'
import { collect } from '../server/flow.ts'
import { prompt, responseFor, type Item } from '../server/domain.ts'
import type { Agent } from '../server/codex.ts'
import { timeline } from '../server/mind.ts'

const silent = {
  deliver: false,
  content: '',
  why: '',
  key: '',
  links: [],
  done: false,
  afterMinutes: 0,
  nextMinutes: 30,
  insights: []
}
const response = (content: string) => ({
  next: 'answer',
  content,
  tracking: [],
  changes: [],
  proposals: []
})
const tick = async (e: Engine) => {
  e.tick()
  await sleep(12)
}
function input(e: Engine, goal: string, room?: string) {
  const item = e.dialogue.submit(
    e,
    { request: crypto.randomUUID(), mode: 'auto', stream: true, room, spec: { title: goal, goal } },
    false
  )!
  return collect(e, item)
}
function fixture(run: Agent['run'], path = ':memory:') {
  const e = new Engine(path, { run })
  let now = new Date(2026, 11, 28, 10).getTime()
  e.now = () => now
  return { e, advance: (ms = 1300) => (now += ms) }
}
const messages = ['帮我查一下服务器为什么超时', '对了，是 UAT 环境', '昨天晚上开始的', '先不要动配置']
test('four distinct messages become one request, unrelated message starts a separate conversation turn', async () => {
  const seen: Item[] = []
  const { e, advance } = fixture(async (i) => {
    seen.push(i)
    if (i.segments) return { groups: [[0, 1, 2, 3], [4]] }
    return response('ok')
  })
  const items = [...messages, '想聊聊其他的'].map((m) => input(e, m))
  await tick(e)
  assert.equal(seen.length, 0)
  advance()
  await tick(e)
  await tick(e)
  await tick(e)
  assert.deepEqual(seen[0].segments, [...messages, '想聊聊其他的'])
  assert.equal(seen.length, 3)
  assert.equal(seen[1].spec.goal, messages.join('\n'))
  assert.ok(!seen[1].thread?.lookup)
  assert.deepEqual(e.get(items[0].id).thread?.parts, messages)
  assert.equal(e.get(items[4].id).status, 'passed')
  assert.equal(e.list().filter((i) => i.thread?.folded).length, 3)
  e.db.close()
})
test('late output cannot win after an in-flight correction; a side chat can run concurrently', async () => {
  let stopped = false
  const side = crypto.randomUUID()
  const { e, advance } = fixture(async (i, s) => {
    if (i.segments) return { groups: [[0, 1]] }
    if (i.spec.goal === messages[0]) {
      await new Promise<void>((resolve) =>
        s.addEventListener('abort', () => {
          stopped = true
          resolve()
        })
      )
      return response('stale')
    }
    return response(i.spec.goal)
  })
  const a = input(e, messages[0])
  advance()
  await tick(e)
  const b = input(e, '另一件事', side)
  advance()
  await tick(e)
  assert.equal(e.get(a.id).status, 'running')
  assert.equal(e.get(b.id).status, 'passed')
  input(e, messages[1])
  advance()
  await sleep(12)
  await tick(e)
  await tick(e)
  assert.ok(stopped)
  assert.equal(e.get(a.id).results[0]?.text, messages.slice(0, 2).join('\n'))
  e.dialogue.change({ action: 'save', id: crypto.randomUUID(), text: '偏好简洁' })
  const ctx = e.dialogue.context(input(e, '继续', side))!
  assert.ok(ctx.preferences.includes('偏好简洁'))
  assert.deepEqual(
    ctx.previous.map((p) => p.question),
    ['另一件事']
  )
  e.db.close()
})
test('malformed grouping cannot omit, duplicate or invent user messages', async () => {
  const { e, advance } = fixture(async (i) => (i.segments ? { groups: [[0, 0]] } : response('ok')))
  const a = input(e, 'a'),
    b = input(e, 'b')
  advance()
  await tick(e)
  await tick(e)
  await tick(e)
  assert.equal(e.get(a.id).status, 'passed')
  assert.equal(e.get(b.id).status, 'passed')
  e.db.close()
})
const want = '请持续留意新动态'
const proposal = {
  action: 'start',
  goal: '出现新进展再说',
  query: '',
  quote: want,
  days: 3,
  minutes: 30,
  id: ''
}
test('a recurring search requires approval, survives restart and rechecks scope before sending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'og-watch-')),
    path = join(dir, 'store.sqlite')
  try {
    const { e, advance } = fixture(
      async () => ({ ...response('ok'), tracking: [{ ...proposal, query: '公开展览信息' }] }),
      path
    )
    input(e, want)
    advance()
    await tick(e)
    const w = e.attention.list()[0]
    assert.equal(w.state, 'pending')
    assert.equal(e.attention.tick(), undefined)
    e.db.close()
    const seen: Item[] = []
    const f = fixture(async (i) => {
      seen.push(i)
      return {
        ...silent,
        deliver: true,
        key: 'event',
        why: '有新进展',
        content: '新展览',
        links: ['https://example.org/latest']
      }
    }, path)
    const d = f.e
    d.dialogue.change({ action: 'save', id: crypto.randomUUID(), text: '私人背景' })
    assert.ok(d.attention.control(w.id, w.rev, 'activate'))
    d.attention.tick()
    await tick(d)
    assert.equal(seen.length, 1)
    assert.doesNotMatch(prompt(seen[0]), /私人背景/)
    assert.match(prompt(seen[0]), /公开展览信息/)
    assert.ok(responseFor(seen[0]).safeParse(silent).success)
    assert.ok(d.attention.control(w.id, w.rev + 1, 'pause'))
    d.attention.tick()
    assert.ok(!d.list().some((i) => i.thread?.notice))
    assert.ok(d.attention.control(w.id, w.rev + 2, 'resume'))
    d.attention.tick()
    await tick(d)
    d.attention.tick()
    assert.equal(d.list().filter((i) => i.thread?.notice).length, 1)
    f.advance(31 * 60000)
    d.attention.tick()
    await tick(d)
    d.attention.tick()
    assert.equal(d.list().filter((i) => i.thread?.notice).length, 1)
    d.db.close()
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})
test('local follow waits for changes, respects silence and can be stopped by dialogue', async () => {
  let count = 0,
    signal = 'v1'
  const { e, advance } = fixture(async (i) => {
    if (i.order) {
      count++
      return silent
    }
    if (i.spec.goal === want) return { ...response('ok'), tracking: [proposal] }
    return {
      ...response('ok'),
      tracking: [{ ...proposal, action: 'stop', id: i.following![0].id, quote: i.spec.goal }]
    }
  })
  e.attention.signals = () => [signal]
  input(e, want)
  advance()
  await tick(e)
  e.attention.tick()
  await tick(e)
  advance(31 * 60000)
  e.attention.tick()
  await tick(e)
  assert.equal(count, 1)
  signal = 'v2'
  advance(31 * 60000)
  e.attention.tick()
  await tick(e)
  assert.equal(count, 2)
  assert.ok(!e.list().some((i) => i.thread?.notice))
  input(e, '到此为止')
  advance()
  await tick(e)
  assert.deepEqual(e.attention.list(), [])
  e.db.close()
})
test('idle reflection is grounded, revocable and delayed until awake; no repeated calls on unchanged input', async () => {
  let requested = 0
  const { e, advance } = fixture(async (i) => {
    if (!i.order) return response('ok')
    requested++
    return {
      ...silent,
      deliver: true,
      key: 'idea',
      why: '两次反馈一致',
      content: '整理好的文字',
      insights: [
        { text: '偏好简洁', kind: 'pattern', confidence: 0.9, refs: [0, 1] },
        { text: '无依据', kind: 'goal', confidence: 0.9, refs: [0, 9] }
      ]
    }
  })
  const ids = [crypto.randomUUID(), crypto.randomUUID()]
  for (const [n, id] of ids.entries())
    e.db
      .prepare('INSERT INTO learned VALUES(?,?,?,?,?,?,?)')
      .run(id, '手动交代', 'topic' + n, '尽量简明' + n, crypto.randomUUID(), e.now(), 0)
  input(e, '继续')
  advance()
  await tick(e)
  advance(13 * 3600000)
  e.attention.tick()
  await tick(e)
  e.attention.tick()
  assert.equal(e.attention.notes().length, 1)
  assert.ok(!e.list().some((i) => i.thread?.notice))
  advance(10 * 3600000)
  e.attention.tick()
  assert.equal(e.list().filter((i) => i.thread?.notice && i.thread.id === timeline).length, 1)
  advance(25 * 3600000)
  e.attention.tick()
  await tick(e)
  assert.equal(requested, 1)
  e.dialogue.change({ action: 'forget', id: ids[0] })
  assert.deepEqual(e.attention.notes(), [])
  e.db.close()
})

test('an unrelated message leaves a running answer intact during classification', async () => {
  let release!: () => void
  let calls = 0
  const { e, advance } = fixture(async (i) => {
    if (i.segments) return { groups: [[0], [1]] }
    if (i.spec.goal === 'first') {
      calls++
      await new Promise<void>((r) => (release = r))
    }
    return response(i.spec.goal)
  })
  const a = input(e, 'first')
  advance()
  await tick(e)
  const b = input(e, 'other')
  release()
  await sleep(12)
  assert.equal(e.get(a.id).status, 'running')
  advance()
  await tick(e)
  await tick(e)
  await tick(e)
  assert.equal(e.get(a.id).results[0].text, 'first')
  assert.equal(e.get(b.id).status, 'passed')
  assert.equal(calls, 1)
  e.db.close()
})

test('interrupted public checks cannot publish an unverified saved reply', async () => {
  const { e, advance } = fixture(async (i) =>
    i.order
      ? new Promise(() => {})
      : { ...response('ok'), tracking: [{ ...proposal, query: '公开展览信息' }] }
  )
  input(e, want)
  advance()
  await tick(e)
  const w = e.attention.list()[0]
  e.attention.control(w.id, w.rev, 'activate')
  e.attention.tick()
  await tick(e)
  const job = e.list().find((i) => i.thread?.pulse?.web)!
  assert.equal(job.status, 'running')
  e.active.clear()
  Object.assign(e.agent, {
    recover: () => ({
      ...silent,
      deliver: true,
      key: 'news',
      content: '未核实',
      why: '变化',
      links: ['https://example.org/news']
    })
  })
  e.reconcile()
  e.attention.tick()
  assert.equal(e.get(job.id).status, 'blocked')
  assert.ok(!e.list().some((i) => i.thread?.notice))
  e.db.close()
})

test('a stalled classifier cannot keep an already finished answer waiting forever', async () => {
  let release!: () => void
  const { e, advance } = fixture(async (i) => {
    if (i.segments) return new Promise(() => {})
    await new Promise<void>((r) => (release = r))
    return response('finished')
  })
  const a = input(e, 'first')
  advance()
  await tick(e)
  input(e, 'another')
  release()
  await sleep(12)
  advance()
  await tick(e)
  advance(61000)
  await tick(e)
  assert.equal(e.get(a.id).status, 'passed')
  e.db.close()
})
