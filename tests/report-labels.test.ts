import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('用户目标中原有的带引号名称不会因为出现在后续补丁里而丢失，日志和补丁正文仍过滤', () => {
  const item = {
    spec: { title: '复盘', goal: '增加「导出运行报告」和“验收记录”，排查「SENSITIVE_LOG」' },
    project: { tests: [{ output: 'SENSITIVE_LOG' }] },
    plan: ['显示「导出运行报告」按钮'],
    results: [{
      text: '--- a/x\n+++ b/x\n@@ -0,0 +1,4 @@\n+导出运行报告\n+验收记录\n+SENSITIVE_LOG\n+PRIVATE_PATCH\n',
      checks: [{ ok: true }, { ok: true, label: '核验', detail: '引用 PRIVATE_PATCH 和 SENSITIVE_LOG' }]
    }]
  } as unknown as Item
  const report = buildRunReport(item)
  assert.match(report, /增加「导出运行报告」和“验收记录”/)
  assert.match(report, /显示「导出运行报告」按钮/)
  assert.doesNotMatch(report, /SENSITIVE_LOG|PRIVATE_PATCH/)
})
