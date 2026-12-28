import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { discoverTests } from '../server/acceptance.ts'
import { changes, clone, validateCommand } from '../server/project-files.ts'
import { classifyTest } from '../server/project-test.ts'
import { Engine } from '../server/engine.ts'

test('自动复测保留基线，新增失败单测要求返工，重试不能缩减范围', (t) => {
  const temp = mkdtempDisposableSync(join(process.cwd(), '.unit-'))
  t.after(() => temp.remove())
  const base = join(temp.path, 'base')
  const snapshot = join(temp.path, 'snapshot')
  const locked = 'node --test tests/b.test.ts tests/c.test.ts'
  for (const dir of ['server', 'tests']) mkdirSync(join(base, dir), { recursive: true })
  for (const name of ['project-files', 'project-test', 'engine', 'codex'])
    writeFileSync(join(base, 'server', name + '.ts'), '')
  writeFileSync(join(base, 'package.json'), '{"name":"opengod","type":"module"}')
  for (const name of ['b', 'c'])
    writeFileSync(
      join(base, 'tests', name + '.test.ts'),
      "import {test} from 'node:test'; test('ok',()=>{})"
    )
  clone(base, snapshot)
  mkdirSync(join(snapshot, 'tests/sub'))
  for (const name of ['project', 'sub/ignored', 'a'])
    writeFileSync(
      join(snapshot, 'tests', name + '.test.ts'),
      "import assert from 'node:assert'; assert.fail('fresh')"
    )
  const db = new Engine(':memory:', { run: async () => assert.fail() })
  t.after(() => db.db.close())
  const item = db.create({ title: '自动复测', goal: '修复计算结果' }, '1')
  item.stage = 'work'
  item.plan = ['实现']
  item.project = {
    config: { root: base, command: locked, automatic: true, apply: false, fingerprint: 'a'.repeat(64) },
    base,
    snapshot: base,
    baseDigest: changes(base, base).digest,
    branch: '',
    identity: '',
    completed: [],
    tests: [],
    history: [],
    repairing: false,
    ready: false,
    files: []
  }
  const p = item.project
  const inspect = (path = snapshot) => changes(base, path, p.baseDigest, p)
  const command = locked + ' tests/a.test.ts'
  assert.equal(inspect().command, command)
  p.config.automatic = false
  assert.equal(inspect().command ?? p.config.command, locked)
  p.config.automatic = true
  p.config.command = 'node --test tests/b.test.ts'
  assert.throws(() => inspect(), /基线命令/)
  p.config.command = locked
  const [exe, ...args] = validateCommand(inspect().command!)
  const run = spawnSync(exe, args, { cwd: snapshot, encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(run.status, 1)
  assert.match(run.stdout, /fresh/)
  const step = {
    report: { summary: '新增', question: '', options: [], recommended: 0, reason: '' },
    changes: inspect(),
    snapshot,
    test: {
      ...classifyTest(command, run.status, run.stdout),
      elapsed: 1,
      output: run.stdout,
      code: run.status
    }
  }
  assert.throws(() => db.accept(item, { ...step, test: { ...step.test, command: locked } }), /复测命令/)
  db.accept(item, {
    ...step,
    test: {
      ...classifyTest(command, 0, 'Permission denied'),
      elapsed: 1,
      output: 'Permission denied',
      code: 0
    }
  })
  assert.equal(p.retest, true)
  assert.equal(inspect().command, command)
  assert.equal(item.repairs, 0)
  db.accept(item, step)
  assert.equal(item.repairs, 1)
  assert.equal(item.stage, 'work')
  assert.deepEqual(
    p.tests.map((run) => run.command),
    [command, command]
  )
  assert.equal(p.config.command, locked)
  assert.equal(inspect().command, command)
  const other = join(temp.path, 'other')
  clone(base, other)
  assert.throws(() => inspect(other), /删除或改名/)
  writeFileSync(join(other, 'tests/renamed.test.ts'), '')
  assert.throws(() => inspect(other), /删除或改名/)
  writeFileSync(join(snapshot, 'tests/bad name.test.ts'), '')
  assert.throws(() => inspect(), /白名单/)
})

test('Go 无用例记录不能证明通过', () => {
  for (const note of ['no tests to run', 'no test files'])
    assert.equal(classifyTest('go test ./...', 0, 'ok  pkg  0.003s [' + note + ']').ok, false)
  assert.equal(classifyTest('go test ./...', 0, 'ok  pkg  0.003s').ok, true)
})

test('组合脚本保留测试并过滤纯构建', () => {
  const select = (script: string) =>
    discoverTests(JSON.stringify({ scripts: { test: script } }), new Set()).defaultCommand
  assert.equal(select('npm run build && node --test'), 'npm test')
  assert.equal(select('npm run build && vitest run'), 'npm test')
  assert.equal(select('npm run build && webpack'), '')
  assert.equal(select('npm run build && custom-bundler'), '')
  assert.equal(select('tsc && vite build'), '')
})

test('独立权限错误阻塞，断言值中的权限文案可返工', () => {
  for (const error of ['Permission denied', 'Operation not permitted']) {
    assert.equal(classifyTest('npm test', 0, error + '\npass 1').classification, 'environment')
    assert.equal(classifyTest('npm test', 1, 'AssertionError: ' + error).classification, 'code')
  }
})
