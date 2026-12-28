import test from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../server/engine.ts'
import { Codex } from '../server/codex.ts'
import { inspectVersion } from '../server/project-io.ts'
import { atlas } from '../server/recall.ts'
import { Fake } from './fake.ts'

const question = (mode: string) => ({
  mode,
  request: crypto.randomUUID(),
  spec: { title: '问题', goal: '查一查 UAT 连接', criteria: [] }
})
test('retrieve an older note and its explicit neighbor, mute, revise, erase', () => {
  const e = new Engine(':memory:', new Fake())
  const d = e.dialogue
  const save = (text: string, id: string = crypto.randomUUID()) => {
    assert.equal(d.change({ action: 'save', id, text }), undefined)
    return id
  }
  const a = save('UAT 连接超时'),
    b = save('检查出口地址')
  for (let i = 0; i < 55; i++) save('摄影样本' + i)
  const graph = () => atlas(e.db, d.memory(true).preferences)
  d.change({ action: 'link', id: a, other: b, on: true })
  const item = d.submit(e, question('talk'), false)!
  const ctx = d.context(item, true)!
  assert.ok(ctx.preferences.includes('UAT 连接超时'))
  assert.ok(ctx.preferences.includes('检查出口地址'))
  assert.ok(ctx.preferences.length <= 12)
  assert.ok(graph().recent.some((r) => r.id === b && r.reason === '手动关联'))
  d.change({ action: 'mute', id: b, on: true })
  assert.ok(!d.context(item)!.preferences.includes('检查出口地址'))
  save('UAT 已恢复', a)
  assert.equal(graph().revisions[0].text, 'UAT 连接超时')
  assert.ok(!graph().recent.some((r) => r.id === a || r.id === b))
  d.change({ action: 'forget', id: a })
  assert.deepEqual(graph().revisions, [])
  assert.ok(!graph().edges.some((x) => x.a === a || x.b === a))
  e.db.close()
})

test(
  'source inspection checks scope, copy, cleanup and drift',
  { skip: process.platform !== 'darwin' },
  async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'atlas-')))
    const root = join(tmp, 'demo'),
      store = join(tmp, 'store'),
      runs = join(store, 'runs')
    const e = new Engine(':memory:', new Fake())
    try {
      mkdirSync(root)
      mkdirSync(runs, { recursive: true })
      writeFileSync(join(root, 'foo.ts'), 'export const demo=1')
      writeFileSync(join(root, '.env'), 'TEST=omitted')
      const info = await inspectVersion(root, store)
      const item = e.dialogue.submit(e, question('inspect'), false, info)!
      item.attempt = crypto.randomUUID()
      const work = join(runs, item.attempt, 'work')
      const agent = new Codex(runs)
      let calls = 0
      Object.assign(agent, {
        invoke: async (id: string, project: boolean, writable: boolean) => {
          calls++
          assert.equal(id, item.attempt)
          assert.ok(project && !writable)
          assert.equal(readFileSync(join(work, 'foo.ts'), 'utf8'), 'export const demo=1')
          assert.ok(!existsSync(join(work, '.env')))
          return { content: 'ok' }
        }
      })
      const run = () => agent.run(item, new AbortController().signal, () => {})
      await run()
      assert.ok(!existsSync(work))
      writeFileSync(join(root, 'foo.ts'), 'changed')
      await assert.rejects(run, /项目已变化/)
      assert.equal(calls, 1)
    } finally {
      e.db.close()
      rmSync(tmp, { recursive: true, force: true })
    }
  }
)
