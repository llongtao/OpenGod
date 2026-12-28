import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { discoverTests } from '../server/acceptance.ts'
import { changes, clone, deliver, validateCommand } from '../server/project-files.ts'
import { projectPrompt, projectRubric } from '../server/project-run.ts'
import { blocksTest, classifyTest, testTranscript } from '../server/project-test.ts'
import { Engine } from '../server/engine.ts'

const pkg = readFileSync('package.json', 'utf8')
const modules = ['engine', 'project-files', 'project-test', 'project-run', 'codex', 'acceptance'].map(
  (n) => 'server/' + n + '.ts'
)
const host = 'tests/project.test.ts'
const command = 'node --test tests/a.test.ts'
const report = { summary: '修复计算', question: '', reason: '', options: [], recommended: 0 }

test('自身动态发现直接单测，说明宿主排除原因，保留手动入口', () => {
  const paths = readdirSync('tests').map((n) => 'tests/' + n)
  const files = new Set([...modules, ...paths, 'tests/sub/ignored.test.ts'])
  const plan = discoverTests(pkg, files)
  const units = paths.filter((f) => f.endsWith('.test.ts') && f !== host && f !== 'tests/loopback.test.ts').sort()
  assert.deepEqual(validateCommand(plan.defaultCommand), ['node', '--test', ...units])
  assert.match(plan.excluded.join(' '), /tests\/project\.test\.ts.*沙箱/)
  assert.match(plan.excluded.join(' '), /loopback.*回环/)
  assert.ok(plan.commands.includes('npm test'))
  files.add('tests/future.test.ts')
  assert.match(discoverTests(pkg, files).defaultCommand, /future\.test\.ts/)
  assert.doesNotMatch(plan.defaultCommand, /future/)
  const empty = discoverTests(pkg, new Set([...modules, host]))
  assert.equal(empty.defaultCommand, '')
  assert.match(empty.reason, /单元测试/)
})

test('同名普通项目不排除宿主文件，优先单测，拒绝构建和空脚本', () => {
  assert.equal(discoverTests(pkg, new Set([host])).defaultCommand, 'npm test')
  for (const script of ['tsc --noEmit', 'npm run build', 'echo ok', 'node --test']) {
    const scripts = { test: script, build: 'vite build' }
    assert.equal(discoverTests(JSON.stringify({ scripts }), new Set()).defaultCommand, '')
    const more = { ...scripts, 'test:browser': 'playwright test', 'test:unit': 'vitest run' }
    assert.equal(
      discoverTests(JSON.stringify({ scripts: more }), new Set()).defaultCommand,
      'npm run test:unit'
    )
  }
})

function evidence(code: number, output: string, cmd = command) {
  return { ...classifyTest(cmd, code, output), code, output, elapsed: 1 }
}
test('按退出码和用例证据分类，兼容没有分类的历史记录', () => {
  for (const [code, output, kind] of [
    [0, 'ℹ pass 2', 'passed'],
    [0, 'pass 2\nfail 1', 'code'],
    [1, 'ERR_ASSERTION', 'code'],
    [1, 'not ok 1 - boundary', 'code'],
    [1, 'not ok 1\nsandbox-exec: sandbox_apply: Operation not permitted', 'environment'],
    [1, '不能选择系统、用户或服务数据目录', 'environment'],
    [1, 'spawn npm ENOENT', 'environment'],
    [0, 'tests 0', 'unknown'],
    [0, 'done', 'unknown'],
    [1, 'unexpected exit', 'unknown']
  ] as const) {
    const run = evidence(code, output)
    assert.equal(run.classification, kind, output)
    assert.ok(run.reason)
    assert.equal(run.ok, kind === 'passed')
    assert.equal(
      blocksTest({ code, output, elapsed: 1, ok: run.ok }),
      ['environment', 'unknown'].includes(kind)
    )
  }
  for (const cmd of ['npm run build', 'npm run check', 'npm run typecheck'])
    assert.equal(evidence(0, 'pass 1', cmd).classification, 'unknown')
  assert.equal(classifyTest(command, null, 'pass 1', '超时').classification, 'unknown')
})

test('退出码为零时仍识别 pytest 错误和失败汇总', () => {
  for (const log of ['1 passed, 1 error', '2 errors, 1 passed', '1 passed, 1 failed', '1 passed\nErrors: 2'])
    assert.equal(evidence(0, log, 'pytest').classification, 'code', log)
  assert.equal(evidence(0, '1 passed, 0 errors', 'pytest').classification, 'passed')
})

test('TAP 跳过和待办均不能单独证明通过', () => {
  const skipped = 'ok 1 - example # SKIP\nok 2 - pending # todo later'
  assert.equal(evidence(0, skipped).classification, 'unknown')
  assert.equal(evidence(0, skipped + '\nok 3 - real').classification, 'passed')
  assert.equal(evidence(0, 'ok 1\n  not ok 2 - broken').classification, 'code')
})

test('长日志中跨块的早期失败优先于末尾成功记录，输出超限不能通过', () => {
  const log = testTranscript()
  log.collect('1 passed, 1 er')
  log.collect('ror\n' + 'x'.repeat(20000) + '\n1 passed')
  assert.equal(log.finish('pytest', 0).classification, 'code')
  const huge = testTranscript()
  huge.collect('ok 1\n' + 'x'.repeat(4 * 1024 * 1024))
  assert.equal(huge.finish(command, 0).classification, 'unknown')
})

test('unittest 汇总须有实际通过，脚本吞掉失败退出码仍需返工', () => {
  const check = (output: string) => evidence(0, output, 'python3 -m unittest discover -s tests')
  assert.equal(check('Ran 1 test').classification, 'unknown')
  assert.equal(check('Ran 1 test\nOK (skipped=1)').classification, 'unknown')
  assert.equal(check('Ran 2 tests\nOK (skipped=1, expected failures=1)').classification, 'unknown')
  assert.equal(check('Ran 2 tests in 0.001s\n\nOK (skipped=1)').classification, 'passed')
  assert.equal(check('Ran 1 test\nOK').classification, 'passed')
  assert.equal(check('Ran 1 test\nFAILED (failures=1)').classification, 'code')
  assert.equal(check('Ran 1 test\nFAILED (errors=1)').classification, 'code')
})

test('断言中的权限错误值允许返工，真实沙箱拒绝仍阻塞', () => {
  for (const output of [
    "AssertionError: expected 'EPERM' but got 'EACCES'",
    "not ok 1\n  expected: 'permission denied'\n  code: 'ERR_ASSERTION'"
  ]) {
    const run = evidence(1, output)
    assert.equal(run.classification, 'code')
    assert.equal(blocksTest(run), false)
  }
  assert.equal(evidence(1, 'Error: EACCES: permission denied, open file').classification, 'environment')
  assert.equal(evidence(1, 'AssertionError: child failed\nsandbox-exec: sandbox_apply: Operation not permitted').classification, 'environment')
})

// Synthetic snapshots avoid host project selection and nested sandbox-exec.
function setup(t: TestContext, cmd = command, self = true) {
  const temp = mkdtempDisposableSync(join(process.cwd(), '.acceptance-'))
  t.after(() => temp.remove())
  const base = join(temp.path, 'base'),
    snapshot = join(temp.path, 'snapshot')
  for (const dir of ['server', 'tests']) mkdirSync(join(base, dir), { recursive: true })
  writeFileSync(join(base, 'package.json'), self ? pkg : '{}')
  for (const file of [...modules, host, 'tests/a.test.ts', 'app.ts'])
    writeFileSync(join(base, file), 'export {}\n')
  clone(base, snapshot)
  writeFileSync(join(snapshot, 'app.ts'), 'export const value=1')
  const db = new Engine(':memory:', { run: async () => assert.fail('不应调用模型') })
  t.after(() => db.db.close())
  const item = db.create({ title: '验收', goal: '修复计算结果' }, '1')
  item.project = {
    config: { root: base, command: cmd, fingerprint: 'a'.repeat(64), apply: true },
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
  const step = (output: string, code = 1) =>
    db.accept(item, {
      report,
      snapshot,
      changes: changes(base, snapshot),
      test: evidence(code, output, cmd)
    })
  return { db, item, base, snapshot, step }
}

test('规划保留手动命令，基线阻塞重试留存证据，断言失败允许开发', (t) => {
  const { db, item } = setup(t, 'npm test')
  assert.match(projectPrompt(item), /"验收命令":"npm test"/)
  const baseline = evidence(1, 'spawn npm ENOENT', 'npm test')
  db.accept(item, { baseline })
  assert.equal(item.status, 'blocked')
  assert.equal(item.repairs, 0)
  const next = evidence(1, 'ERR_ASSERTION', 'npm test')
  db.accept(item, {
    baseline: next,
    reply: { reason: '', question: '', options: [], recommended: 0, steps: ['修复计算'] }
  })
  const saved = db.get(item.id)
  assert.equal(saved.stage, 'work')
  assert.deepEqual(saved.project?.previousBaselines, [baseline])
  assert.deepEqual(saved.project?.baseline, next)
})

test('新增文件不改变本轮命令，环境和未知结果保留快照，仅代码失败消耗返工次数', (t) => {
  const { db, item, snapshot, step } = setup(t)
  item.stage = 'work'
  writeFileSync(join(snapshot, 'tests/future.test.ts'), 'export {}')
  for (const output of ['sandbox-exec: denied', 'unexpected exit']) {
    step(output)
    assert.equal(item.status, 'blocked')
    assert.equal(item.project?.retest, true)
    assert.equal(item.project?.snapshot, snapshot)
    assert.equal(item.repairs, 0)
  }
  step('ERR_ASSERTION')
  const saved = db.get(item.id)
  assert.equal(saved.status, 'queued')
  assert.equal(saved.repairs, 1)
  assert.equal(saved.project?.repairing, true)
  assert.equal(saved.project?.completed.length, 1)
  assert.deepEqual(
    saved.project?.tests,
    ['sandbox-exec: denied', 'unexpected exit', 'ERR_ASSERTION'].map((s) => evidence(1, s))
  )
  assert.equal(saved.project?.config.command, command)
})

test('步骤采纳、通过复测后的验收和写回均拒绝安全模块变化', (t) => {
  const { db, item, base, snapshot, step } = setup(t)
  item.stage = 'work'
  for (const file of modules) {
    writeFileSync(join(snapshot, file), 'export const changed=true')
    assert.throws(() => db.accept(item, { report, snapshot }), /安全关键文件/)
    assert.equal(item.project?.snapshot, base)
    writeFileSync(join(snapshot, file), 'export {}\n')
  }
  step('pass 1', 0)
  assert.equal(item.stage, 'review')
  writeFileSync(join(snapshot, 'server/acceptance.ts'), 'export {}')
  const checks = projectRubric(item).map(() => ({ ok: true, evidence: '模拟通过' }))
  assert.throws(() => db.accept(item, { checks }), /安全关键文件/)
  assert.throws(() => deliver(base, item.project!, item.results[0].sha), /安全关键文件/)
  assert.equal(readFileSync(join(base, 'app.ts'), 'utf8'), 'export {}\n')
  assert.equal(item.repairs, 0)
})

test('普通项目允许同名源码变化，仍保护已有测试与配置', (t) => {
  const { base, snapshot } = setup(t, 'npm test', false)
  writeFileSync(join(snapshot, modules[0]), 'export const changed=true')
  assert.ok(changes(base, snapshot).files.includes(modules[0]))
  for (const file of [host, 'package.json']) {
    writeFileSync(join(snapshot, file), '{"changed":true}')
    assert.throws(() => changes(base, snapshot), /不能改动已有测试/)
    writeFileSync(join(snapshot, file), readFileSync(join(base, file)))
  }
})
