import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('任意字段引用完整证据时仅遮盖引用，保留后续评审结论', () => {
  const item = {
    spec: { title: '复盘' },
    project: { tests: [{ output: 'SECRET_TEST' }], baseline: { output: 'private diagnostic' } },
    results: [{
      text: '',
      checks: [
        { ok: false },
        { ok: false, label: '验证', detail: '失败原因：SECRET_TEST，仍需修复。\n诊断: private diagnostic；建议复查' }
      ]
    }]
  } as unknown as Item
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /SECRET_TEST|private diagnostic/)
  assert.match(report, /失败原因：.*，仍需修复。/)
  assert.match(report, /诊断: .*；建议复查/)
})

test('多个围栏之间及之后的目标、步骤和评审结论均保留', () => {
  const item = {
    spec: { title: '复盘', goal: '检查\n```diff\nSECRET\n```\n修复页面\n~~~log\nSECRET\n~~~\n验证窄屏' },
    project: { completed: ['完成\n```\nSECRET\n```\n已复测'] },
    results: [{
      text: '', checks: [{ ok: true }, { ok: true, detail: '核对\n~~~\nSECRET\n~~~\n符合要求' }]
    }]
  } as unknown as Item
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /SECRET/)
  assert.match(report, /检查[\s\S]*修复页面[\s\S]*验证窄屏[\s\S]*已复测[\s\S]*符合要求/)
})
