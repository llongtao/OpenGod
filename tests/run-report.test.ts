import assert from 'node:assert/strict'
import test from 'node:test'
import { createTwoFilesPatch } from 'diff'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function fixture() {
  return {
    spec: { title: '示例', goal: '修复显示' },
    status: 'passed',
    stage: 'review',
    runs: 4,
    plan: ['修改页面'],
    project: {
      config: { root: '/app' },
      completed: ['已修改'],
      base: '/internal/base',
      snapshot: '/internal/copy'
    }
  } as Item
}
test('逐版统计文件和行数，区分基线、复测与评审，排除原始证据', () => {
  const i = fixture()
  const p = i.project!
  const failed = { ok: false, output: 'PRIVATE_LOG', elapsed: 10, code: 1 }
  p.previousBaselines = [failed]
  p.baseline = { ...failed, classification: 'environment' }
  p.tests = [failed, { ...failed, ok: true, code: 0 }]
  p.files = ['latest-only']
  i.results = ['PRIVATE_PATCH\nx\n', 'PRIVATE_PATCH\n'].map((body, n) => ({
    text:
      createTwoFilesPatch('a/main.ts', 'b/main.ts', 'old\n', body) +
      (n ? '' : createTwoFilesPatch('/dev/null', 'b/first.ts', '', 'extra\n')),
    sha: '',
    time: n,
    checks: [
      { label: '独立复测', ok: !!n, detail: 'PRIVATE_CHECK' },
      { label: '显示正常', ok: !!n, detail: n ? '核对通过 /internal/copy' : '仍有错位' }
    ]
  }))
  i.events = [{ at: 1, message: '未通过验收，自动修复第 1 次 · PRIVATE_FRAGMENT' }]
  const report = buildRunReport(i)
  assert.match(report, /修复显示[\s\S]*修改页面 — 已修改/)
  assert.match(report, /Codex 调用次数：4/)
  assert.match(report, /历史基线 1：未通过[\s\S]*原版测试：环境故障/)
  const [, first, last] = report.split('### 第 ')
  assert.match(first, /2 个文件 · \+3 · -1 · main.ts · first.ts/)
  assert.match(first, /独立复测：未通过[\s\S]*独立评审：未通过[\s\S]*仍有错位/)
  assert.match(last, /1 个文件 · \+1 · -1 · main.ts/)
  assert.match(last, /独立复测：通过[\s\S]*独立评审：通过[\s\S]*核对通过/)
  assert.doesNotMatch(last, /first.ts/)
  assert.doesNotMatch(report, /PRIVATE|internal|latest-only|@@/)
})
test('保留限额等待和恢复，排序不改变原记录', () => {
  const i = fixture()
  i.status = 'queued'
  i.wait = { kind: 'quota', reason: '调用上限', due: 3000 }
  i.events = [
    { at: 2000, message: '已自动恢复 · Codex 额度不足' },
    { at: 1000, message: 'Codex 额度不足，到期自动继续' }
  ]
  const before = structuredClone(i)
  const report = buildRunReport(i)
  assert.match(report, /等待恢复[\s\S]*调用上限 · 预计恢复 1970-01-01T00:00:03.000Z/)
  assert.match(report, /额度不足，到期自动继续[\s\S]*已自动恢复/)
  assert.deepEqual(i, before)
})
test('旧记录明确标注缺失信息', () => {
  const i = { spec: { title: '旧项目' }, project: {}, status: 'paused' } as Item
  const report = buildRunReport(i)
  assert.match(report, /调用次数：未记录/)
  assert.match(report, /版本未记录/)
  i.results = [{ text: '不完整', time: 0, sha: '', checks: [] }]
  const old = buildRunReport(i)
  assert.match(old, /补丁无法解析/)
  assert.match(old, /独立评审：未记录/)
  assert.doesNotMatch(old, /undefined|NaN|不完整/)
})
