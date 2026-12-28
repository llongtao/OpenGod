import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function deliveryReport(output: string) {
  const question = '默认配送方式？'
  const options = ['到店自取', '送货上门'].map(label => ({ label, impact: '默认使用' + label }))
  const choice = { question, options }
  return buildRunReport({
    spec: { title: '结算页', goal: '设置配送方式', choice },
    project: { history: [{ ...choice, answer: 1 }], tests: [{ output }] },
    results: [{
      text: '--- a/Checkout.tsx\n+++ b/Checkout.tsx\n@@ -1,3 +1,3 @@\n <button>\n-  选择配送方式\n+  送货上门\n </button>\n',
      checks: [
        { ok: true, label: '独立复测', detail: output },
        { ok: true, label: '符合决定「默认配送方式？」→ 送货上门', detail: '已替换「选择配送方式」，复测引用「PRIVATE_LOG」' }
      ]
    }],
    events: [{ at: 20, message: '已选择「送货上门」，自动续办' }]
  } as unknown as Item)
}

test('预设选项单独出现在 JSX 行时，评审和事件均保留实际选择', () => {
  const report = deliveryReport('TAP version 13\nPRIVATE_LOG')
  assert.match(report, /符合决定「默认配送方式？」→ 送货上门（通过）/)
  assert.match(report, /已选择「送货上门」，自动续办/)
  assert.doesNotMatch(report, /选择配送方式|<button>|@@ -1,3|TAP version 13|PRIVATE_LOG/)
})

test('测试日志也包含完整预设选项时，日志脱敏优先', () => {
  const report = deliveryReport('送货上门\nPRIVATE_LOG')
  assert.match(report, /符合决定「默认配送方式？」→ \[原始证据已省略\]（通过）/)
  assert.match(report, /已选择「\[原始证据已省略\]」，自动续办/)
  assert.doesNotMatch(report, /送货上门|PRIVATE_LOG/)
})
