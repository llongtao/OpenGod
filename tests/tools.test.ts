import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine } from '../server/engine.ts'
import { prompt, responseFor, type Item } from '../server/domain.ts'
import { lookup, localIntent } from '../server/intent.ts'
import { trending, plainRanking } from '../server/public-web.ts'
import { Fake } from './fake.ts'
import { Codex } from '../server/codex.ts'

const question = '可以帮我查一下github热榜吗'
function ask(db: Engine, goal: string) {
  return db.dialogue.submit(
    db,
    { request: crypto.randomUUID(), mode: 'auto', spec: { goal, title: goal } },
    false
  )!
}
async function done(e: Engine, i: Item) {
  for (let n = 0; n < 100; n++) {
    e.tick()
    await sleep(8)
    const v = e.get(i.id)
    if (v.status === 'passed') return v
  }
  throw Error(e.get(i.id).note)
}
test('public intent, offline and local boundaries', () => {
  assert.ok(plainRanking(question))
  assert.ok(!plainRanking('GitHub 热榜哪些适合我'))
  assert.equal(
    lookup('帮我看看 GitHub 本周 Python 热榜')?.url,
    'https://github.com/trending/python?since=weekly'
  )
  assert.equal(lookup('打开 https://github.com/openai/codex')?.kind, 'page')
  assert.equal(lookup('查一下今天的国际新闻')?.kind, 'search')
  for (const s of [
    '别联网，查下 GitHub 热榜',
    '查一下 localhost',
    '打开 https://example.com/?secret=foo',
    '帮我查下 UAT 超时',
    '查下我之前的偏好',
    '你了解我多少',
    '查一下 https://192.168.1.20'
  ])
    assert.equal(lookup(s), undefined)
  assert.equal(localIntent('查一下 demo 为什么超时', true), 'read')
  assert.equal(localIntent('帮我修复 demo 的报错', true), 'write')
  assert.equal(localIntent('不要检查这个项目', true), undefined)
})
test('direct ranking reads real-shaped HTML, no model or personal context', async () => {
  const db = new Engine(':memory:', {
    run: async () => {
      throw Error('unexpected model')
    }
  })
  db.publicReader = async () =>
    trending(
      '<article class="Box-row"><h2><a href="/org/repo">repo</a></h2><p>hello</p>42 stars today</article>',
      'https://github.com/trending?since=daily'
    )
  db.dialogue.change({ action: 'save', id: crypto.randomUUID(), text: '私人背景' })
  const i = ask(db, question)
  assert.deepEqual(db.dialogue.context(i), { previous: [], preferences: [] })
  const item = await done(db, i)
  assert.match(item.results[0].text, /org\/repo/)
  assert.match(item.results[0].text, /42 今日新增星标/)
  assert.ok(item.thread?.sourceUrl)
  assert.ok(!item.thread.skipped)
  db.db.close()
})
test('model requests one search for an implicit public question, never forwards generated query or memories', async () => {
  const seen: Item[] = []
  const db = new Engine(':memory:', {
    run: async (i) => {
      seen.push(i)
      if (!i.thread?.lookup)
        return { next: 'search', content: 'do not deliver', query: 'private-model-query' }
      return { content: 'verified' }
    }
  })
  db.dialogue.change({ action: 'save', id: crypto.randomUUID(), text: '私人背景' })
  const item = await done(db, ask(db, '今年的世界冠军是哪支队伍'))
  assert.equal(seen.length, 2)
  assert.ok(
    responseFor(seen[0]).safeParse({ content: '', changes: [], proposals: [], next: 'search' }).success
  )
  assert.doesNotMatch(prompt(seen[1]), /私人背景|private-model-query|禁用工具/)
  assert.equal(item.results[0].text, 'verified')
  assert.equal(item.runs, 2)
  db.db.close()
})
test('only public lookup enables native live search and no shell', async () => {
  const db = new Engine(':memory:', new Fake())
  const c = new Codex('/unused')
  const args: unknown[][] = []
  Object.assign(c, {
    invoke: async (...a: unknown[]) => {
      args.push(a)
      return { content: 'ok' }
    }
  })
  for (const s of ['你了解我多少', '查一下今天的新闻', '不要联网查今天的新闻']) {
    const i = ask(db, s)
    i.attempt = crypto.randomUUID()
    await c.run(i, new AbortController().signal, () => {})
  }
  assert.deepEqual(
    args.map((a) => [a[1], a[8]]),
    [
      [false, false],
      [false, true],
      [false, false]
    ]
  )
  db.db.close()
})
test('profile recall includes older background without disabled memories', () => {
  const db = new Engine(':memory:', new Fake())
  const muted = crypto.randomUUID()
  db.dialogue.change({ action: 'save', id: muted, text: '不会暴露' })
  db.dialogue.change({ action: 'mute', id: muted, on: true })
  for (let i = 0; i < 8; i++)
    db.dialogue.change({ action: 'save', id: crypto.randomUUID(), text: '关注领域' + i })
  const ctx = db.dialogue.context(ask(db, '你了解我多少'))!
  assert.equal(ctx.preferences.length, 8)
  assert.ok(!ctx.preferences.includes('不会暴露'))
  db.db.close()
})
test('supplement cancels current run, rejects stale answer, same request is idempotent', async () => {
  const db = new Engine(':memory:', {
    run: async (i, signal) => {
      if (i.runs === 1)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true })
        )
      return { content: i.runs === 1 ? 'stale' : i.spec.goal, changes: [], proposals: [] }
    }
  })
  const i = ask(db, '帮我想一个名字')
  db.tick()
  const rev = db.get(i.id).rev,
    key = crypto.randomUUID()
  db.amend(i.id, rev, '只要中文', key)
  db.amend(i.id, rev, '只要中文', key)
  const v = await done(db, i)
  assert.equal(v.results.length, 1)
  assert.equal(v.results[0].text, '帮我想一个名字\n补充要求：只要中文')
  assert.equal(v.runs, 2)
  db.db.close()
})
