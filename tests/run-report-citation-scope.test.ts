import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

function review(detail: string) {
  const report = buildRunReport({
    spec: { title: '复盘' },
    project: {
      baseline: { output: 'diagnostic\nCodex\nOpenGod' },
      tests: [{ output: 'privateToken\nprivateToken expired' }]
    },
    results: [{
      text: '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+patchValue\n',
      checks: [{ ok: false }, { label: '复核', ok: false, detail }]
    }]
  } as unknown as Item)
  return report.split('复核（未通过）：')[1].split('\n\n')[0]
}

const hidden = '[原始证据已省略]'

test('引用提示与证据之间可包含来源说明，保留同句结论', () => {
  assert.equal(
    review('评审引用了测试输出中的 privateToken，仍需修复。'),
    `评审引用了测试输出中的 ${hidden}，仍需修复。`
  )
  assert.equal(
    review('摘录上次复测日志里的 diagnostic；建议重新验证。'),
    `摘录上次复测日志里的 ${hidden}；建议重新验证。`
  )
})

test('一次引用覆盖重复项和不同来源的并列证据，逐项优先匹配最长片段', () => {
  assert.equal(review('引用 privateToken 和 privateToken，需修复。'), `引用 ${hidden} 和 ${hidden}，需修复。`)
  assert.equal(
    review('引用了测试输出中的 privateToken expired、diagnostic 以及 patchValue，建议复查。'),
    `引用了测试输出中的 ${hidden}、${hidden} 以及 ${hidden}，建议复查。`
  )
})

test('引号和来源说明可出现在并列项中，后续结论保持原样', () => {
  const md = review('引用“privateToken”和 diagnostic、补丁中的 patchValue，需复查。')
  assert.doesNotMatch(md, /privateToken|diagnostic|patchValue/)
  assert.equal(md.split(hidden).length, 4)
  assert.ok(md.endsWith('，需复查。'))
})

test('引用范围在正文恢复时结束，保留业务描述和较长标识符', () => {
  const conclusion = '，Codex 调用正常。OpenGod 支持输出 Codex 调用次数。'
  assert.equal(review('引用 privateToken' + conclusion), '引用 ' + hidden + conclusion)
  const tail = ' 后检查 Codex 调用次数及 OpenGod 页面。'
  assert.equal(review('引用 privateToken 和 diagnostic' + tail), `引用 ${hidden} 和 ${hidden}${tail}`)
  const identifiers = '引用了测试输出中的 privateTokenExtra、privateToken-dev 及 privateToken_2。'
  assert.equal(review(identifiers), identifiers)
  const business = '已支持输出 Codex 和 OpenGod 的调用次数。'
  assert.equal(review(business), business)
  const next = '，Codex 和 OpenGod 的状态正常。'
  assert.equal(review('引用 privateToken' + next), '引用 ' + hidden + next)
})
