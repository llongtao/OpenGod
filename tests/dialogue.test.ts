import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine, Conflict } from '../server/engine.ts'
import { prompt, type Item } from '../server/domain.ts'
import { Fake } from './fake.ts'
import { memoryChoices, saveChoices } from '../server/memory-import.ts'

function turn(goal: string, thread?: string) {
  return {
    request: crypto.randomUUID(),
    thread,
    mode: 'talk',
    spec: { title: '愿望', goal, criteria: [] }
  }
}
async function until(db: Engine, id: string, status: Item['status'] = 'passed') {
  for (let j = 0; j < 250 && db.get(id).status !== status; j++) {
    db.tick()
    await sleep(10)
  }
  assert.equal(db.get(id).status, status)
}
test('one continuing conversation serializes replies and retains accepted decisions', async () => {
  const seen: Item[] = []
  const agent = new Fake()
  const db = new Engine(':memory:', {
    run: (i, signal, start) => {
      seen.push(i)
      return agent.run(i, signal, start)
    }
  })
  const first = turn('我想每周留半天陪女儿，可总被工作打断。')
  const root = db.dialogue.submit(db, first, false)!
  assert.equal(db.dialogue.submit(db, first, false)!.id, root.id)
  assert.throws(() => db.dialogue.submit(db, { ...first, mode: 'task' }, false), Conflict)
  const second = db.dialogue.submit(db, turn('她喜欢骑车。', first.request), false)!
  const other = db.dialogue.submit(db, turn('新话题'), false)!
  db.tick()
  assert.equal(db.get(second.id).runs, 0)
  await until(db, second.id)
  assert.equal(db.get(root.id).runs, 1)
  await until(db, other.id)
  assert.equal(db.get(other.id).runs, 1)
  assert.equal(other.thread?.id, root.thread?.id)
  assert.equal(seen.find((i) => i.id === other.id)?.context?.previous.length, 2)
  assert.match(db.get(second.id).results[0].text, /挑路线/)
  assert.match(prompt(seen.find((i) => i.id === second.id)!), /最容易守住的半天/)
  const choice = {
    question: '哪一天？',
    options: [
      { label: '周六', impact: '提前准备' },
      { label: '周日', impact: '晚一天' }
    ]
  }
  const request = turn('按这个思路安排', first.request)
  const task = db.dialogue.submit(
    db,
    { ...request, mode: 'task', spec: { ...request.spec, choice } },
    false
  )!
  await until(db, task.id, 'decision')
  db.answer(task.id, db.get(task.id).decision!.id, 1)
  await until(db, task.id)
  assert.deepEqual(
    seen.filter((i) => i.id === task.id).map((i) => i.stage),
    ['plan', 'work', 'review']
  )
  assert.ok(db.get(task.id).results[0].checks.length)
  const follow = db.dialogue.submit(db, turn('最后选了哪天？', first.request), false)!
  await until(db, follow.id)
  assert.equal(seen.at(-1)!.context?.previous.at(-1)?.choice, '周日')
  assert.ok(JSON.stringify(seen.at(-1)!.context).includes('新话题'))
  assert.equal(db.dialogue.memory().preferences[0].quote, '每周留半天陪女儿')
  db.db.close()
})
test('preferences persist across restart, can be corrected, suspended and forgotten, and are absent from stored items and non-chat work', async () => {
  const home = mkdtempSync(join(tmpdir(), 'opengod-mem-'))
  const path = join(home, 'db.sqlite')
  try {
    const before = new Engine(path, new Fake())
    const id = crypto.randomUUID()
    const action = 'save'
    before.dialogue.change({ id, action, text: '周日休息' })
    before.dialogue.change({ id, action, text: '周六陪家人' })
    assert.ok(before.dialogue.change({ id: crypto.randomUUID(), action, text: '周六陪家人' }))
    before.db.close()
    const db = new Engine(path, new Fake())
    const i = db.dialogue.submit(db, turn('聊聊下周'), false)!
    assert.deepEqual(db.dialogue.context(i)?.preferences, ['周六陪家人'])
    assert.equal(db.dialogue.context(db.create(i.spec, 'ordinary')), undefined)
    await until(db, i.id)
    assert.ok(!JSON.stringify(db.get(i.id)).includes('周六陪家人'))
    assert.ok(!('context' in db.get(i.id)))
    db.dialogue.change({ action: 'use', on: false })
    assert.deepEqual(db.dialogue.context(i)?.preferences, [])
    db.dialogue.change({ action: 'use', on: true })
    db.dialogue.change({ action: 'forget', id })
    assert.deepEqual(db.dialogue.memory(), { enabled: true, initiative: true, preferences: [] })
    assert.throws(() => db.dialogue.change({ action, id, text: 'x'.repeat(161) }))
    await until(db, db.list().find((j) => j.id !== i.id)!.id)
    db.db.close()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
test('context bound and privacy scope enforced even if agent settings change', () => {
  const db = new Engine(':memory:', new Fake())
  const root = turn('仅本话题')
  assert.equal(db.dialogue.submit(db, turn('不存在', root.request), false), undefined)
  db.dialogue.submit(db, root, false)
  for (let k = 0; k < 10; k++) db.dialogue.submit(db, turn('问' + k, root.request), false)
  const latest = db.dialogue.submit(db, { ...turn('继续', root.request), collaborate: true }, true)!
  assert.equal(latest.origin, '手动交代')
  assert.equal(db.dialogue.context(latest)?.previous.length, 8)
  assert.equal(db.dialogue.context(latest)?.previous[0].question, '问2')
  assert.throws(() => db.dialogue.submit(db, { ...turn('禁止'), project: {} }, false))
  const shared = { ...turn('允许协作'), collaborate: true }
  db.dialogue.submit(db, shared, true)
  assert.equal(db.dialogue.submit(db, turn('关闭协作后', shared.request), false), undefined)
  assert.throws(() =>
    db.dialogue.submit(
      db,
      {
        ...turn('继续', root.request),
        spec: { ...root.spec, source: 'x', cases: [{ label: 'a', input: 1, expected: 2 }] }
      },
      true
    )
  )
  db.db.close()
})

test('agreed follow-up is one local reminder tied to the original conversation, never a new draft', async () => {
  const { Concerns } = await import('../server/concerns.ts')
  const db = new Engine(':memory:', new Fake())
  const c = new Concerns(db.db)
  const first = db.dialogue.submit(db, turn('留时间散步'), false)!
  const now = new Date(2026, 11, 31, 20).getTime()
  const revisit = c.revisit(first.id, first.spec.title, 1, now)
  assert.deepEqual(c.revisit(first.id, first.spec.title, 1, now), revisit)
  const [row] = c.list()
  assert.equal(row.conversationItem, first.id)
  assert.equal(row.due, new Date(2027, 0, 1, 19).getTime())
  let count = 0
  for (const time of [row.due - 1, row.due, row.due + 1]) {
    c.prepare(time, () => {
      throw new Error('unexpected draft')
    })
    c.tick(time, () => {
      count++
    })
  }
  assert.equal(count, 1)
  assert.equal(c.list()[0].draftFailed, undefined)
  c.act({ id: row.id, rev: 1, action: 'later' }, row.due)
  assert.equal(c.list()[0].due, row.due + 3600000)
  c.act({ id: row.id, rev: 2, action: 'done' }, row.due + 3600000)
  c.tick(row.due + 3600001, () => {
    count++
  })
  assert.equal(count, 1)
  db.db.close()
})

test('both work slots busy do not delay a reply and an unfinished reply does not hold back a task', async () => {
  const running = new Map<string, (v: unknown) => void>()
  const db = new Engine(':memory:', {
    run(i, signal, start) {
      start(process.pid)
      return new Promise((resolve) => running.set(i.id, resolve))
    }
  })
  const ask = (text: string) => db.dialogue.submit(db, { ...turn(text), mode: 'auto' }, false)!
  const a = ask('帮我写一份总结')
  const b = ask('帮我准备一份提纲')
  db.tick()
  assert.deepEqual(db.lanes(), { work: 2, chat: 0 })
  const chat = ask('最近我想学点什么，你怎么看？')
  const third = ask('帮我整理一份清单')
  db.tick()
  assert.deepEqual(db.lanes(), { work: 2, chat: 1 })
  assert.equal(db.get(chat.id).status, 'running')
  const quick = ask('你在忙什么？')
  assert.equal(quick.runs, 0)
  assert.match(quick.results[0].text, /2 件事在执行/)
  assert.equal(db.get(third.id).status, 'queued')
  const plan = {
    steps: ['准备'],
    question: '格式？',
    options: [
      { label: '长', impact: '完整版' },
      { label: '短', impact: '精简版' }
    ],
    recommended: 0,
    reason: '完整'
  }
  running.get(a.id)!(plan)
  await sleep(10)
  db.tick()
  assert.equal(db.get(a.id).status, 'decision')
  assert.equal(db.get(third.id).status, 'running')
  assert.equal(db.get(chat.id).status, 'running')
  running.get(chat.id)!({ content: '我在听。' })
  running.get(b.id)!(plan)
  running.get(third.id)!(plan)
  await sleep(10)
  assert.equal(db.get(chat.id).status, 'passed')
  assert.deepEqual(db.lanes(), { work: 0, chat: 0 })
  db.db.close()
})

import { grounded } from '../server/evidence.ts'
import { responseFor, reflectionSchema } from '../server/domain.ts'
const add = (text: string, quote = text) => ({ text, quote, action: 'add', target: '' })
const suggest = (quote: string, refs: string[], kind = 'prepare') => ({
  quote,
  refs,
  kind,
  title: '交接前核对',
  why: '两条新的约束都影响交接',
  goal: '根据约束写一份交接核对卡'
})
const reply = (changes: unknown[] = [], proposals: unknown[] = []) => ({
  content: '收到',
  changes,
  proposals
})
function fixture(path = ':memory:') {
  let answer: unknown
  const seen: Item[] = []
  const fake = new Fake()
  const db = new Engine(path, {
    async run(i, signal, start) {
      seen.push(i)
      if (i.thread?.mode !== 'talk') return fake.run(i, signal, start)
      start(process.pid)
      return answer
    }
  })
  const send = async (goal: string, result: unknown, collaborate = false) => {
    answer = result
    const input = { ...turn(goal), mode: 'auto', collaborate }
    const item = db.dialogue.submit(db, input, collaborate)!
    await until(db, item.id)
    return { item: db.get(item.id), input }
  }
  return { db, seen, send, mem: () => db.dialogue.memory().preferences }
}
const profile = [
  { agent: 'Codex', text: '用户正在为小镇绘制地图' },
  { agent: 'Gemini', text: '希望先看到手绘草图' }
]
function bringIn(db: Engine, automatic = false) {
  const choices = memoryChoices(db.dialogue, automatic, profile)
  const ids = choices.candidates.map((p) => p.id)
  db.tx(() => saveChoices(db.dialogue, choices, { scope: choices.scope, ids }))
}

test('personal questions, greetings and identity all use the conversation model', async (t) => {
  const { db, send, seen } = fixture()
  t.after(() => db.db.close())
  for (const question of ['你了解我吗？', '你是谁', '在吗', '你了解opengod吗']) {
    const { item } = await send(question, { ...reply(), content: '自由回复' + question })
    assert.equal(item.results[0].text, '自由回复' + question)
    assert.equal(item.runs, 1)
  }
  assert.deepEqual(seen[0].context?.understand?.facts, {})
  bringIn(db)
  await send('后来呢', reply())
  assert.match(prompt(seen.at(-1)!), /小镇绘制地图/)
})

test('a new conversation uses selected, scoped memories after restart and knows its own product', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'og-import-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const path = join(home, 'store.sqlite')
  const first = fixture(path)
  bringIn(first.db)
  assert.deepEqual(first.db.list(), [])
  first.db.db.close()
  const { db, seen, send, mem } = fixture(path)
  t.after(() => db.db.close())
  assert.equal(mem().length, 2)
  assert.deepEqual(memoryChoices(db.dialogue, false, profile).candidates, [])
  assert.equal(memoryChoices(db.dialogue, true, profile).candidates.length, 2)
  const { item } = await send('你了解我吗？', reply())
  const context = seen[0].context!.understand!
  for (const [key, text] of Object.entries(context.facts)) {
    assert.equal(context.imported![key], profile.find((p) => p.text === text)?.agent)
  }
  assert.equal(Object.keys(context.facts).length, 2)
  assert.match(prompt(seen[0]), /与神对话/)
  assert.match(prompt(seen[0]), /用户正在为小镇绘制地图/)
  assert.doesNotMatch(JSON.stringify(item), /用户正在为小镇绘制地图/)
  const self = await send('你了解opengod吗', reply())
  assert.equal(self.item.runs, 1)
  assert.match(prompt(seen.at(-1)!), /你就是 OpenGod/)
  await send('你了解 OpenGod 的哪些功能？', reply())
  assert.match(prompt(seen.at(-1)!), /运行设置/)
  await send('另一个协作范围', reply(), true)
  assert.deepEqual(seen.at(-1)?.context?.understand?.facts, {})
  assert.doesNotMatch(JSON.stringify(seen.at(-1)?.context), /小镇绘制地图|手绘草图/)
  await send('我的密码是测试用的', reply())
  assert.doesNotMatch(JSON.stringify(seen.at(-1)?.context), /小镇绘制地图|手绘草图/)
})

test('imports cannot initiate paid background checks and are not evidence for proactive drafts', async (t) => {
  const { db, seen, send, mem } = fixture()
  t.after(() => db.db.close())
  bringIn(db, true)
  db.dialogue.mind.signals = () => ['权限被拒绝']
  assert.equal(db.dialogue.mind.watch(db, true), undefined)
  await send('准备交接', reply([], [suggest('准备交接', ['m1', 'm2'])]), true)
  assert.equal(db.list().length, 1)
  assert.equal(
    db.dialogue.mind.valid('手动协作', {
      facts: [{ id: mem()[0].id, revision: 0 }],
      signals: []
    }),
    false
  )
  await send('我喜欢午休', reply([add('喜欢午休')]), true)
  db.dialogue.mind.signals = () => ['有新的阻碍']
  const check = db.dialogue.mind.watch(db, true)!
  assert.deepEqual(db.dialogue.context(check)?.understand?.facts, { m1: '喜欢午休' })
  await until(db, check.id)
  assert.doesNotMatch(JSON.stringify(seen.at(-1)?.context), /小镇绘制地图|手绘草图/)
})

test('correction, revocation and suspension also remove paraphrased replies from future context', async (t) => {
  const { db, seen, send, mem } = fixture()
  t.after(() => db.db.close())
  bringIn(db)
  const echo = { ...reply(), content: '那张地图，可以先画家门口的桥。' }
  await send('你了解我吗？', echo)
  const facts = seen[0].context!.understand!.facts
  const key = Object.keys(facts).find((k) => facts[k].includes('小镇'))!
  const map = mem().find((p) => p.text.includes('小镇'))!
  db.dialogue.change({ action: 'use', on: false })
  await send('继续吧', reply())
  assert.doesNotMatch(JSON.stringify(seen.at(-1)?.context), /小镇绘制地图|手绘草图|家门口的桥/)
  db.dialogue.change({ action: 'use', on: true })
  await send(
    '改画城市了',
    reply([{ action: 'replace', target: key, text: '准备画城市', quote: '改画城市了' }])
  )
  assert.equal(mem().find((p) => p.id === map.id)?.text, '准备画城市')
  await send('下一步呢', { ...reply(), content: '可以先画火车站。' })
  assert.doesNotMatch(JSON.stringify(seen.at(-1)?.context), /小镇绘制地图|家门口的桥/)
  db.dialogue.change({ action: 'forget', id: map.id })
  await send('还记得什么', reply())
  const next = JSON.stringify(seen.at(-1)?.context)
  assert.doesNotMatch(next, /小镇绘制地图|家门口的桥|城市|火车站/)
  assert.match(next, /手绘草图/)
  assert.ok(db.list().some((i) => i.results[0].text === echo.content))
})

test('selection is bound to the preview scope and content, never to row position', (t) => {
  const { db, mem } = fixture()
  t.after(() => db.db.close())
  const preview = memoryChoices(db.dialogue, false, profile)
  const ids = preview.candidates.map((p) => p.id)
  const save = (choices: typeof preview, input: unknown) =>
    db.tx(() => saveChoices(db.dialogue, choices, input))
  const input = { scope: preview.scope, ids }
  assert.throws(() => save(memoryChoices(db.dialogue, true, profile), input), Conflict)
  assert.throws(() => save(memoryChoices(db.dialogue, false, profile.slice(1)), input), Conflict)
  assert.throws(() => save(preview, { ...input, ids: [ids[1], ids[1]] }), Conflict)
  assert.throws(() => save(preview, { ...input, text: '客户端提供的信息' }))
  assert.equal(mem().length, 0)
  save(memoryChoices(db.dialogue, false, [...profile].reverse()), { ...input, ids: [ids[0]] })
  assert.equal(mem()[0].text, profile[0].text)
})

test('free-form model evidence, correction, restart, isolation, forgetting and idempotence', async () => {
  const home = mkdtempSync(join(tmpdir(), 'og-mind-'))
  try {
    const path = join(home, 'db')
    const a = fixture(path)
    const text = '每回翻三四个窗口才能找到同一个决定，心都累了。'
    const { input } = await a.send(text, reply([add('希望减少交接时的窗口切换', '翻三四个窗口')]))
    assert.equal(a.seen[0].context?.understand?.initiative, true)
    const schema=responseFor(a.seen[0])
    assert.deepEqual({...schema.shape}, {...reflectionSchema.shape, next:Reflect.get(schema.shape,'next')})
    assert.ok(schema.safeParse({...reply(),next:'answer'}).success)
    assert.ok(!schema.safeParse({...reply(),next:'execute-shell'}).success)
    const first = a.mem()[0]
    assert.equal(first.quote, '翻三四个窗口')
    a.db.db.close()
    const { db, seen, mem, send } = fixture(path)
    const update = '只要结论留在一个地方，工作怎么分都行'
    await send(
      update,
      reply([
        {
          action: 'replace',
          target: 'm1',
          text: '统一保留决策结论，执行可并行',
          quote: '只要结论留在一个地方'
        }
      ])
    )
    assert.equal(seen[0].context?.understand?.facts.m1, first.text)
    assert.equal(mem()[0].changes, 1)
    assert.equal(mem()[0].id, first.id)
    db.dialogue.submit(db, input, false)
    assert.equal(mem().length, 1)
    const q = await send('说说你理解的原则', reply())
    assert.ok(!prompt(seen.at(-1)!).includes('翻三四个窗口'))
    assert.ok(!JSON.stringify(q.item).includes('统一保留'))
    await send(
      '另一个授权范围',
      reply([{ action: 'forget', target: 'm1', text: '', quote: '另一个授权范围' }]),
      true
    )
    assert.deepEqual(seen.at(-1)?.context?.understand?.facts, {})
    assert.equal(mem().length, 1)
    await send(
      '忘掉窗口这个偏好',
      reply([{ action: 'forget', target: 'm1', text: '', quote: '忘掉窗口这个偏好' }])
    )
    assert.equal(mem().length, 0)
    assert.equal(db.db.prepare('SELECT count(*) n FROM memory_evidence').get()!.n, 0)
    db.db.close()
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})
test('reject invented quotes and sensitive content; malformed model extras do not lose chat, no keyword fallback', async () => {
  const { db, mem, send, seen } = fixture()
  for (const text of ['我喜欢喝茶', '之前我偏好中文回答', '她说我爱午睡', '我想每周陪家人'])
    await send(text, reply())
  await send('试一试', reply([add('咖啡', '咖啡'), add('密码 123456', '试一试')]))
  await send('我的验证码 123456', reply([add('容易忘记', '我的')]))
  assert.equal(seen.at(-1)!.context?.understand, undefined)
  const bad = await send('我想每周留时间画画', { content: '继续说', changes: 'not valid' })
  assert.equal(bad.item.thread?.skipped, true)
  assert.equal(bad.item.results[0].text, '继续说')
  assert.equal(mem().length, 0)
  db.dialogue.change({ action: 'use', on: false })
  await send('我想每周散步', reply([add('散步')]))
  assert.equal(mem().length, 0)
  db.db.close()
})
test('only a relevant model proposal backed by multiple facts becomes a scoped, independently checked text draft', async () => {
  const { db, mem, send, seen } = fixture()
  await send('不想再手动抄写结果', reply([add('不想再手动抄写结果')]))
  await send('交接得快点', reply([add('交接得快点')], [suggest('交接得快点', ['n1', 'n1'])]))
  await send('先试一试', reply([], [suggest('先试一试', ['m1', 'm5'])]))
  assert.equal(db.list().filter((i) => i.thread?.proactive).length, 0)
  await send(
    '单人维护，没时间反复核对',
    reply([add('单人维护')], [suggest('没时间反复核对', ['m1', 'n1'])])
  )
  db.tick()
  const draft = db.list().find((i) => i.thread?.proactive)!
  assert.equal(draft.thread?.why, '两条新的约束都影响交接')
  assert.equal(draft.project, undefined)
  await until(db, draft.id)
  assert.deepEqual(
    seen.filter((i) => i.id === draft.id).map((i) => i.stage),
    ['plan', 'work', 'review']
  )
  assert.equal(seen.at(-1)?.context?.preferences.length, 2)
  assert.deepEqual(seen.at(-1)?.context?.previous, [])
  assert.ok(db.get(draft.id).results[0].checks.every((c) => c.ok))
  await send('别让我反复复制', reply([], [suggest('反复复制', ['m1', 'm2'])]))
  db.tick()
  assert.equal(db.list().filter((i) => i.thread?.proactive).length, 1)
  await send('写得太冗长了', reply([add('写得太冗长了')], [suggest('太冗长了', ['n1', 'm1'], 'revise')]))
  db.tick()
  const revision = db.list().find((i) => i.thread?.reflection)!
  await until(db, revision.id)
  assert.equal(mem().length, 4)
  db.db.close()
})
test('signal staleness, opt-out and memory deletion stop queued or active preparation', async () => {
  for (const mode of ['changed', 'off', 'forget']) {
    const { db, send, mem } = fixture()
    db.dialogue.mind.signals = () => ['已启用但没有权限']
    await send('不想每次都跑来排查', reply([add('每次都跑来排查')], [suggest('跑来排查', ['n1', 's1'])]))
    db.dialogue.mind.flush(db)
    const task = db.list().find((i) => i.thread?.proactive)!
    if (mode === 'off') db.dialogue.change({ action: 'initiative', on: false })
    if (mode === 'changed') db.dialogue.mind.signals = () => []
    if (mode === 'forget') db.dialogue.change({ action: 'forget', id: mem()[0].id })
    db.tick()
    assert.equal(db.get(task.id).status, 'stopped')
    assert.equal(db.get(task.id).runs, 0)
    db.db.close()
  }
})
test('intervening human correction wins even when an agent reply arrives late', async () => {
  const { db, mem, send } = fixture()
  await send('用户决定', reply([add('用户决定')]))
  let finish!: (value: unknown) => void
  db.agent = {
    run: async () =>
      new Promise((resolve) => {
        finish = resolve
      })
  }
  const i = db.dialogue.submit(db, turn('系统代劳'), false)!
  db.tick()
  db.dialogue.change({ action: 'save', id: mem()[0].id, text: '只保留一个人工决策点' })
  finish(reply([{ action: 'replace', target: 'm1', text: '无需用户决定', quote: '系统代劳' }]))
  await until(db, i.id)
  assert.equal(mem()[0].text, '只保留一个人工决策点')
  assert.ok(!mem()[0].quote)
  db.db.close()
})
test('OpenGod generated evidence validator preserves Unicode, punctuation and contiguous quotes', () => {
  assert.ok(grounded('所有  事都放在一起', '所有 事'))
  assert.ok(grounded('cafe\u0301 好', 'café'))
  assert.ok(grounded('🌄🌊', '🌄🌊'))
  for (const [m, q] of [
    ['所有事都放在一起', '所有一起'],
    ['A B', 'a B'],
    ['a，b', 'a,b'],
    ['a\u200Bb', 'ab'],
    ['a\u202Eb', 'a\u202Eb'],
    ['你', '你'],
    ['a'.repeat(161), 'a'.repeat(161)]
  ])
    assert.ok(!grounded(m, q))
})
test('a fresh blocker can independently trigger assessment and reviewed work without a chat slot or fake user turn', async () => {
  const { db, send, mem } = fixture()
  const mind = db.dialogue.mind
  const issue = '开关开启但系统权限被拒绝'
  assert.equal(mind.watch(db, false), undefined)
  await send('开了就得真的能用', reply([add('开了就得真的能用')]), true)
  assert.equal(mind.watch(db, true), undefined)
  mind.signals = () => [issue]
  assert.equal(mind.watch(db, false), undefined)
  db.dialogue.change({ action: 'initiative', on: false })
  assert.equal(mind.watch(db, true), undefined)
  db.dialogue.change({ action: 'initiative', on: true })
  const obs = mind.watch(db, true)!
  assert.equal(mind.watch(db, true), undefined)
  const prior = db.agent
  let checked: Item | undefined
  db.agent = {
    async run(i, s, start) {
      if (!i.thread?.observation) return prior.run(i, s, start)
      checked = i
      start(process.pid)
      return reply([], [suggest('权限被拒绝', ['m1', 's1'])])
    }
  }
  db.tick()
  assert.deepEqual(db.lanes(), { work: 1, chat: 0 })
  await until(db, obs.id)
  assert.ok(checked)
  assert.deepEqual(checked.context?.previous, [])
  assert.equal(responseFor(checked), reflectionSchema)
  assert.match(prompt(checked), /没有用户发言/)
  db.tick()
  const draft = db.list().find((i) => i.thread?.proactive)!
  await until(db, draft.id)
  assert.deepEqual(db.get(draft.id).thread?.basis?.signals, [issue])
  assert.deepEqual(
    db.get(draft.id).results[0].checks.map((c) => c.ok),
    [true, true]
  )
  const follow = await send('最近在忙什么呀', reply(), true)
  assert.ok(!db.dialogue.context(follow.item)?.previous.some((e) => e.question === obs.spec.goal))
  assert.equal(mem().length, 1)
  mind.signals = () => ['另一个问题']
  assert.equal(mind.watch(db, true), undefined)
  db.db.close()
})
test('observation cannot edit personal memory or propose work from unverified events', async () => {
  for (const reason of ['stale', 'quote', 'memory']) {
    const { db, send, mem } = fixture()
    await send('开了就得真的能用', reply([add('开了就得真的能用')]))
    db.dialogue.mind.signals = () => ['权限被拒绝']
    const obs = db.dialogue.mind.watch(db, false)!
    db.agent = {
      async run() {
        return reply(reason === 'memory' ? [add('运行变化')] : [], [
          suggest(reason === 'quote' ? '权限已恢复' : '权限被拒绝', ['m1', 's1'])
        ])
      }
    }
    if (reason === 'stale') db.dialogue.mind.signals = () => []
    await until(db, obs.id, reason === 'stale' ? 'stopped' : 'passed')
    db.tick()
    assert.equal(mem().length, 1)
    assert.equal(db.list().length, 2)
    db.db.close()
  }
})
test('queued messages submitted with learning disabled cannot learn when re-enabled before dispatch', async () => {
  const { db, mem } = fixture()
  db.dialogue.change({ action: 'use', on: false })
  const row = db.dialogue.submit(db, turn('我喜欢散步'), false)!
  db.dialogue.change({ action: 'use', on: true })
  db.agent = {
    async run() {
      return reply([add('喜欢散步')])
    }
  }
  await until(db, row.id)
  assert.equal(mem().length, 0)
  db.db.close()
})
