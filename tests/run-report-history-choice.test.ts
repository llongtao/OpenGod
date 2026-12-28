import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function checkoutReport(output: string) {
  const history = [
    { question: '默认配送方式？', options: [{ label: '到店自取' }, { label: '送货上门' }], answer: 1 },
    { question: '付款方式？', options: [{ label: '在线支付' }, { label: '货到付款' }], answer: 0 }
  ]
  return buildRunReport({
    spec: { title: '结算页', goal: '设置结算默认值' },
    decision: history[1],
    project: { history, tests: [{ output }] },
    results: [{
      text: '--- a/Checkout.tsx\n+++ b/Checkout.tsx\n@@ -1,3 +1,4 @@\n <button>\n-  到店自取\n+  送货上门\n+  在线支付\n </button>\n',
      checks: [
        { ok: true, label: '独立复测', detail: output },
        { ok: true, label: '符合决定「默认配送方式？」→ 送货上门', detail: '已替换「到店自取」，复测引用「PRIVATE_LOG」' },
        { ok: true, label: '符合决定「付款方式？」→ 在线支付', detail: '付款方式一致' }
      ]
    }],
    events: [
      { at: 20, message: '已选择「送货上门」，自动续办' },
      { at: 30, message: '已选择「在线支付」，自动续办' }
    ]
  } as unknown as Item)
}

test('无预设选项时保留历次开发决定，仍过滤未选中的补丁正文和日志', () => {
  const report = checkoutReport('TAP version 13\nPRIVATE_LOG')
  assert.match(report, /符合决定「默认配送方式？」→ 送货上门（通过）/)
  assert.match(report, /已选择「送货上门」，自动续办/)
  assert.match(report, /符合决定「付款方式？」→ 在线支付（通过）/)
  assert.match(report, /已选择「在线支付」，自动续办/)
  assert.doesNotMatch(report, /到店自取|<button>|@@ -1,3|TAP version 13|PRIVATE_LOG/)
})

test('历史答案同时出现在日志中时优先脱敏，其他答案仍可核对', () => {
  const report = checkoutReport('送货上门\nPRIVATE_LOG')
  assert.match(report, /符合决定「默认配送方式？」→ \[原始证据已省略\]（通过）/)
  assert.match(report, /已选择「\[原始证据已省略\]」，自动续办/)
  assert.doesNotMatch(report, /送货上门|PRIVATE_LOG/)
  assert.match(report, /已选择「在线支付」，自动续办/)
})
