import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  symlinkSync,
  rmSync,
  mkdirSync,
  existsSync,
  lstatSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { ProjectIndex, discoverProjects, recommend, inventory } from '../server/projects.ts'
import { classifyTest } from '../server/project-test.ts'
import { copyDeps } from '../server/project-files.ts'
import { prioritize, verifyPriorities, type Candidate } from '../server/priorities.ts'
import { activityScore } from '../server/activity-rank.ts'

function sample(t: import('node:test').TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'og-activity-')))
  t.after(() => rmSync(home, { force: true, recursive: true }))
  const dir = (path: string) => {
    const out = join(home, path)
    mkdirSync(out, { recursive: true })
    return out
  }
  return { home, dir }
}
test('跨来源目录、别名和重复会话合并，排除临时文件、子代理和聊天内容', async (t) => {
  const { home, dir } = sample(t)
  const root = dir('code/game'),
    sub = dir('code/game/src'),
    alias = join(home, 'alias')
  writeFileSync(join(root, 'package.json'), '{}')
  symlinkSync(root, alias)
  const folder = dir('.codex/sessions/2026/10/01')
  for (const name of ['original', 'copy', 'subagent']) {
    const meta = {
      type: 'session_meta',
      payload: { id: 'one', cwd: alias, source: name === 'subagent' ? {} : 'vscode' }
    }
    writeFileSync(join(folder, 'rollout-' + name + '.jsonl'), JSON.stringify(meta) + '\nprivate-text')
  }
  const devin = new DatabaseSync(join(dir('.local/share/devin/cli'), 'sessions.db'))
  devin.exec('create table sessions(id, working_directory, last_activity_at, hidden)')
  devin.prepare('insert into sessions values(?,?,?,0)').run('two', sub, Date.now() / 1000)
  devin.prepare('insert into sessions values(?,?,?,1)').run('secret', sub, Date.now() / 1000)
  devin.close()
  const gemini = new DatabaseSync(join(dir('.gemini/antigravity-cli'), 'conversation_summaries.db'))
  gemini.exec(
    'create table conversation_summaries(conversation_id, workspace_uris, last_user_input_time,non_top_level)'
  )
  gemini
    .prepare('insert into conversation_summaries values(?,?,?,0)')
    .run('three', JSON.stringify([pathToFileURL(root).href]), new Date().toISOString())
  gemini.close()
  const rows = await discoverProjects(new AbortController().signal, home)
  assert.equal(rows.length, 1)
  const [first] = rows
  assert.equal(first.root, root)
  assert.equal(first.sessions, 3)
  assert.deepEqual(first.sources, ['Codex', 'Devin', 'Gemini'])
  assert.equal(JSON.stringify(rows).includes('private-text'), false)
  assert.equal(recommend(rows, [sub], []), undefined)
  assert.equal(recommend(rows, [], [{ root, updated: first.last }]), undefined)
  assert.equal(recommend(rows, [], [])?.root, root)
  const now = Date.now()
  const refs = [
    '.opengod',
    'code/game/node_modules',
    'code/game/dist',
    'code/game/build',
    'tmp',
    'Library'
  ].map((s, i) => ({ source: 'Codex' as const, id: String(i), at: now, cwd: dir(s) }))
  assert.deepEqual(
    await inventory([...refs, { ...refs[0], cwd: root, at: now - 91 * 86400000 }], home, now),
    []
  )
})
test('活动排序不会让过时高频会话长期霸占首位，关闭后丢弃在途扫描', async () => {
  const now = Date.now()
  assert.ok(activityScore(now, 1, 1, now) > activityScore(now - 32 * 86400000, 3000, 3, now))
  let release!: () => void
  const index = new ProjectIndex(async (signal) => {
    await new Promise<void>((resolve) => {
      release = resolve
    })
    assert.equal(signal.aborted, true)
    return [
      { id: 'a', name: 'sample', sessions: 1, sources: ['Codex'], last: now, root: '/demo', score: 1 }
    ]
  })
  const work = index.refresh(true)
  await index.refresh(false)
  release()
  await work
  assert.deepEqual(index.rows, [])
})
test('按损失和真实历史排序，偶发、无关联、复现不稳定或缺依赖的候选不立项', async () => {
  const history = { sessions: 2, excerpts: ['恢复未提交内容', '消息送达'] }
  const issue = (title: string, impact: Candidate['impact']): Candidate => ({
    title,
    impact,
    frequency: 'normal',
    related: [1],
    consequence: '影响用户',
    expected: '可恢复',
    evidence: '文件',
    witness: "import test from 'node:test';import assert from 'node:assert';import './" + title + "'"
  })
  const a = issue('遗漏', 'missed_action'),
    b = issue('丢失', 'lost_work')
  const { selected } = prioritize(history, {
    insights: [{ priority: '重启后应可继续编辑', refs: [1] }],
    candidates: [
      a,
      b,
      { ...issue('无关', 'lost_work'), related: [2] },
      { ...issue('罕见', 'wrong_outcome'), frequency: 'rare' },
      b
    ]
  })
  assert.deepEqual(selected, [b, a])
  let calls = 0
  const result = await verifyPriorities(
    selected,
    async () => {
      const output = ++calls === 2 ? 'Cannot find package tsx' : 'AssertionError'
      return { ...classifyTest('node --test', 1, output), output, code: 1, elapsed: 1 }
    },
    new AbortController().signal
  )
  assert.equal(calls, 4)
  assert.deepEqual(JSON.parse(result!.witness), [a.witness])
  assert.equal(result?.red.length, 2)
})
test('已通过用例的标题可含错误术语，真实失败仍然阻止验收', () => {
  const log =
    '✔ retry after 1 failed request without TypeError (3.25ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0'
  assert.ok(classifyTest('npm test', 0, log).ok)
  assert.ok(!classifyTest('npm test', 0, log + '\n✖ another test (4ms)\nℹ fail 1').ok)
})
test('复制本机 SDK 需要同时匹配声明、锁文件、安装链接和真实包名，排除私有文件', (t) => {
  const { home, dir } = sample(t)
  const app = dir('game'),
    sdk = dir('sdk')
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({ name: 'sdk' }))
  writeFileSync(join(sdk, 'mod.ts'), 'export const value=1')
  writeFileSync(join(sdk, '.env'), 'test')
  writeFileSync(join(sdk, 'credentials.ts'), 'test')
  symlinkSync('../../sdk', join(dir('game/node_modules'), 'sdk'))
  writeFileSync(join(app, 'package.json'), JSON.stringify({ dependencies: { sdk: 'file:../sdk' } }))
  const lock = (name: string) =>
    writeFileSync(
      join(app, 'package-lock.json'),
      JSON.stringify({
        packages: { 'node_modules/sdk': { link: true, resolved: '../sdk' }, '../sdk': { name } }
      })
    )
  lock('other')
  copyDeps(app, dir('bad'))
  assert.equal(existsSync(join(home, 'bad/node_modules/sdk')), false)
  lock('sdk')
  copyDeps(app, dir('good'))
  const out = join(home, 'good/node_modules/sdk')
  assert.ok(lstatSync(out).isDirectory())
  assert.ok(existsSync(join(out, 'mod.ts')))
  assert.ok(!existsSync(join(out, '.env')) && !existsSync(join(out, 'credentials.ts')))
})
