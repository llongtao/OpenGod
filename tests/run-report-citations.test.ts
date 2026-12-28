import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function report(detail: string) {
  return buildRunReport({
    spec: { title: 'OpenGod 复盘', goal: '展示 Codex 调用次数' },
    project: {
      previousBaselines: [{ output: 'diagnostic\nOpenGod' }],
      tests: [{ output: 'privateToken\nCodex\nprivateToken expired' }]
    },
    results: [{
      text: '--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-old\n+patchValue\n',
      checks: [{ ok: false }, { label: '复核', ok: false, detail }]
    }]
  } as unknown as Item)
}

test('评审明确引用纯字母证据时只遮盖证据，保留同句结论', () => {
  const md = report('评审引用 privateToken，仍需修复。')
  assert.doesNotMatch(md, /privateToken/)
  assert.ok(md.includes('评审引用 [原始证据已省略]，仍需修复。'))
})

test('同一行多次引用基线、补丁和复测时分别匹配最长证据，保留建议', () => {
  const md = report(
    '摘录 diagnostic；补丁：patchValue。引用 privateToken expired，引用 privateToken 后需复查。\n' +
    '测试输出：privateToken；建议重测。\n结论：暂缓。'
  )
  assert.doesNotMatch(md, /diagnostic|patchValue|privateToken|expired/)
  assert.ok(md.includes('后需复查。'))
  assert.ok(md.includes('；建议重测。\n结论：暂缓。'))
})

test('保留普通业务词和包含证据的较长标识符', () => {
  const detail = 'OpenGod 的 Codex 提示正确。引用 privateTokenExtra、引用 privateToken-dev、引用 privateToken_2。'
  const md = report(detail)
  assert.ok(md.includes('OpenGod 复盘'))
  assert.ok(md.includes('展示 Codex 调用次数'))
  assert.ok(md.includes(detail))
})

test('区分输出功能描述与带有完整证据的日志摘录', () => {
  const md = report('已支持输出 Codex 调用次数。日志 diagnostic，建议检查。')
  assert.ok(md.includes('已支持输出 Codex 调用次数。'))
  assert.ok(md.includes('日志 [原始证据已省略]，建议检查。'))
})
