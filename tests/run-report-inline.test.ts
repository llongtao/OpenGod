import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function report(detail: string) {
  return buildRunReport({
    spec: { title: '复盘', goal: '检查 private diagnostics 与 Codex 调用' },
    project: { baseline: { output: 'private diagnostic\nCodex' } },
    results: [{
      text: '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+private patch\n',
      checks: [{ ok: false }, { ok: false, label: '检查', detail }]
    }]
  } as unknown as Item)
}

test('句中重复引用多词证据时保留周围正文和相似词', () => {
  const md = report('评审发现 private diagnostic，仍需修复。另见 private patch 和 private diagnostic。')
  assert.doesNotMatch(md, /private diagnostic\b|private patch/)
  assert.match(md, /评审发现 .*，仍需修复。另见 .* 和 .*。/)
  assert.match(md, /检查 private diagnostics 与 Codex 调用/)
})

test('已知日志后保留下一行结论及同行建议', () => {
  const md = report('测试输出：private diagnostic\n结论：需修复\nstdout: private diagnostic；建议复查')
  assert.doesNotMatch(md, /private diagnostic\b/)
  assert.match(md, /结论：需修复/)
  assert.match(md, /建议复查/)
})

test('旧日志段在明确的结论处结束', () => {
  const md = report('测试日志：\nSECRET\n\nSECRET2\n评审结论：需复查')
  assert.doesNotMatch(md, /SECRET/)
  assert.match(md, /评审结论：需复查/)
})
