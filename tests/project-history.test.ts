import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readProjectHistory, validatedLearning } from '../server/project-history.ts'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost } from '../server/patrol-host.ts'

test('only matching Codex user turns qualify, never adjacent projects, tools, instructions or secrets', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'opengod-history-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'project'),
    alias = join(home, 'old'),
    folder = join(home, 'sessions/2026/01/01')
  mkdirSync(root)
  mkdirSync(folder, { recursive: true })
  symlinkSync(root, alias)
  const meta = (cwd: string, source: unknown = 'vscode') => ({
    type: 'session_meta',
    payload: { cwd, source }
  })
  const msg = (text: string, role = 'user') => ({
    type: 'response_item',
    payload: { type: 'message', role, content: [{ type: 'input_text', text }] }
  })
  const store = (name: string, rows: unknown[]) =>
    writeFileSync(
      join(folder, 'rollout-' + name + '.jsonl'),
      rows.map((v) => JSON.stringify(v)).join('\n')
    )
  const goal = '我需要新承诺能被及时跟进'
  store('ok', [
    meta(alias),
    msg('x'.repeat(190000), 'assistant'),
    msg('助手自己的意见', 'assistant'),
    msg('验证码 123456'),
    msg('<environment_context>private'),
    msg('# AGENTS.md instructions'),
    msg('请发送到 /Users/demo/id'),
    msg(goal),
    { type: 'event_msg', payload: { type: 'user_message', message: goal } },
    { type: 'turn_context', payload: { cwd: home } },
    msg('越过了目录边界')
  ])
  store('wrong', [meta(home), msg('另一个项目的问题')])
  store('agent', [meta(root, { subagent: {} }), msg('受委托的任务')])
  store('bad', [msg('没有会话头')])
  const hidden = join(home, 'hidden')
  writeFileSync(hidden, [meta(root), msg('不要跟随链接')].map((v) => JSON.stringify(v)).join('\n'))
  symlinkSync(hidden, join(folder, 'rollout-link.jsonl'))
  const ac = new AbortController()
  const result = await readProjectHistory(root, ac.signal, home)
  assert.deepEqual(result, { sessions: 1, excerpts: [goal] })
  const summary = validatedLearning(result, [
    { priority: '承诺需要跟进', refs: [1] },
    { priority: '推测性的偏好', refs: [2] },
    { priority: '我的密码很长', refs: [1] }
  ])
  assert.deepEqual(summary, { sessions: 1, messages: 1, priorities: ['承诺需要跟进'] })
  ac.abort()
  await assert.rejects(readProjectHistory(root, ac.signal, home), { name: 'AbortError' })
})
test('historical discovery is scoped to the selected audit and retains only project priorities', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const req = { root: '/project/name', audit: true, fingerprint: 'a'.repeat(64), apply: false }
  const host = {
    engine: { db, paused: false, stopped: false, list: () => [] },
    busy: () => false,
    inspect: () => ({ ...req, identity: 'x', branch: 'main', digest: 'v1' }),
    async check(...args: any[]) {
      const learn = args[5]
      learn?.({ sessions: 1, messages: 2, priorities: ['先完成回归验证'] })
      return { kind: 'clean', note: 'private content' }
    }
  }
  const patrol = new Patrol(host as unknown as PatrolHost)
  assert.throws(() => patrol.start({ ...req, audit: false, history: true }))
  for (const history of [false, true]) {
    patrol.start({ ...req, history })
    patrol.tick()
    await new Promise((r) => setImmediate(r))
    assert.equal(!!patrol.list()[0].learning, history)
  }
  const reload = new Patrol(host as unknown as PatrolHost)
  assert.equal(reload.list()[0].learning?.messages, 2)
  assert.doesNotMatch(JSON.stringify(reload.list()), /private content/)
})

import { ProjectKnowledge } from '../server/project-history.ts'
test('priorities are replaced within one directory and branch, can be forgotten, never include raw turns', () => {
  const db = new DatabaseSync(':memory:')
  const k = new ProjectKnowledge(db)
  const scope = { identity: 'project-id', branch: 'main', root: '/sample/demo' }
  const history = { sessions: 2, messages: 3, priorities: ['优先保留对话中的重要约定'] }
  k.save(scope, history)
  assert.deepEqual(k.get('project-id', 'main'), history.priorities)
  assert.deepEqual(k.get('other', 'main'), [])
  assert.deepEqual(k.get('project-id', 'demo'), [])
  const id = k.list()[0].id
  k.save(scope, { ...history, priorities: ['先处理邮件中的明确请求'] })
  assert.equal(k.list().length, 1)
  assert.deepEqual(k.get('project-id', 'main'), ['先处理邮件中的明确请求'])
  assert.equal(k.forget(id)?.identity, 'project-id')
  assert.equal(k.list().length, 0)
  db.close()
})
