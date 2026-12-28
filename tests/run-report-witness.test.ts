import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('逐版区分默认测试失败、固定反例失败和全部通过，隐藏原始日志', () => {
  const item: Item = {
    id: 'report',
    origin: '自主巡检',
    created: 1,
    updated: 2,
    rev: 1,
    due: 0,
    note: '',
    feedback: '',
    errors: 0,
    repairs: 0,
    events: [],
    results: [],
    spec: { title: '导出', goal: '避免重复导出', criteria: [] },
    status: 'passed',
    stage: 'review',
    runs: 3,
    plan: ['核对验收记录'],
    project: {
      config: { root: '/demo', command: 'npm test', apply: false, fingerprint: 'a'.repeat(64) },
      branch: 'main',
      identity: 'demo',
      baseDigest: 'b'.repeat(64),
      base: '/tmp/base',
      snapshot: '/tmp/candidate',
      completed: [],
      tests: [],
      history: [],
      repairing: false,
      ready: false,
      files: []
    }
  }
  const failed = {
    command: 'npm test',
    classification: 'code' as const,
    reason: '测试断言失败',
    ok: false,
    code: 1,
    elapsed: 350,
    output: 'AssertionError [ERR_ASSERTION]'
  }
  const witness = { ok: false, sha: 'a'.repeat(64), elapsed: 50 }
  item.project!.tests = [
    failed,
    { ...failed, witness, output: '巡检反例未通过\n' + failed.output },
    {
      ...failed,
      ok: true,
      classification: 'passed',
      code: 0,
      reason: '用例通过',
      witness: { ...witness, ok: true },
      output: 'PRIVATE_LOG\n巡检反例已通过'
    }
  ]
  item.results = item.project!.tests.map(({ ok, output }, time) => ({
    time,
    sha: '',
    text: '',
    checks: [{ label: '独立复测', ok, detail: output }]
  }))
  const report = buildRunReport(item)
  assert.deepEqual(report.match(/^- 独立复测：.*$/gm), [
    '- 独立复测：代码缺陷 · npm test · 测试断言失败 · 退出码 1 · 350 ms',
    '- 独立复测：默认测试已通过 · npm test · 固定反例未通过 · 代码缺陷 · 测试断言失败 · 退出码 1 · 总用时 350 ms',
    '- 独立复测：通过 · npm test · 用例通过 · 退出码 0 · 350 ms'
  ])
  assert.doesNotMatch(report, /ERR_ASSERTION|PRIVATE_LOG/)
})
