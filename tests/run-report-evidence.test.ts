import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

const omitted = '[原始证据已省略]'

function fixture(detail: string) {
  return {
    spec: { title: 'OpenGod 复盘', goal: '展示 Codex 调用次数' },
    project: {
      previousBaselines: [{ output: 'traceSample\nOpenGod' }],
      baseline: { output: 'diagnostic\nCodex\nCodex 请求限流' },
      tests: [{ output: 'privateToken\nprivateToken expired\n授权检查失败' }]
    },
    results: [
      {
        text: '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-oldValue\n+patchWord\n',
        checks: [{ detail: 'Prüfwert\nОшибка' }]
      },
      { text: '', checks: [{ ok: false }, { label: '复核', ok: false, detail }] }
    ]
  } as unknown as Item
}

function review(detail: string) {
  return buildRunReport(fixture(detail)).split('复核（未通过）：')[1].split('\n\n')[0]
}

test('括号内的测试输出只替换证据，保留评审原句和结论', () => {
  assert.equal(
    review('评审引用以下测试输出（privateToken），仍需修复。'),
    `评审引用以下测试输出（${omitted}），仍需修复。`
  )
})

test('跨版本的完整证据无须提示词，逐处匹配并保留包裹和前后正文', () => {
  const bodies = [
    'traceSample',
    'diagnostic',
    'privateToken',
    'privateToken expired',
    '授权检查失败',
    'oldValue',
    'patchWord',
    'Prüfwert',
    'Ошибка'
  ]
  for (const body of bodies) {
    for (const [left, right] of [
      ['', '，请核实。'],
      ['另见 ', ''],
      ['发现', '仍需修复。'],
      ['前文（', '）后文'],
      ['Review [', '], retry.'],
      ['検証「', '」完了'],
      ['«', '»'],
      ['（【 “', '” 】）'],
      ['Before **', '** after.'],
      ['评审认为 {', '}；建议复查。'],
      ['核对测试输出：（', '），建议复查。'],
      ['stdout: [', '] followed by a retry.']
    ]) {
      const detail = left + body + right
      assert.equal(review(detail), left + omitted + right, detail)
    }
    const list = [body, body.toUpperCase(), body.toLowerCase()].join(' / ')
    const tail = '。Codex 提示正确。'
    assert.equal(review(list + tail), [omitted, omitted, omitted].join(' / ') + tail)
  }
})

test('相似标识符和正常业务描述不因相邻证据被省略', () => {
  const business = '已支持输出 Codex 和 OpenGod 的调用次数。'
  const conclusion = '和 Codex 调用记录，建议重测。'
  assert.equal(review('引用 privateToken ' + conclusion), '引用 ' + omitted + ' ' + conclusion)
  for (const body of ['privateToken', 'traceSample', 'Prüfwert', 'Ошибка', 'patchWord']) {
    for (const part of ['Extra', '_2', '-dev', 'é', 'Я', '7']) {
      const names = '核对 ' + part + body + '、' + body + part
      assert.equal(review(names + '，' + body + '。' + business), names + '，' + omitted + '。' + business)
    }
  }
})

test('行首补丁标记按原文过滤，目录中的同名证据不会破坏路径识别', () => {
  const item = fixture(
    '-devprivateToken\n+patchWord\n核对 /local data/runs/diagnostic/work/main.ts\n' +
    '复核 /local data/runs/traceSample/snapshot/main.ts privateToken，建议重试。'
  )
  item.project!.snapshot = '/local data/runs/traceSample/snapshot'
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /devprivateToken|patchWord|local data|traceSample|diagnostic|privateToken/)
  assert.ok(report.includes('核对 [内部目录]/main.ts'))
  assert.ok(report.includes(`复核 [内部目录]/main.ts ${omitted}，建议重试。`))
})

test('自由文本中的证据统一过滤，保留调度器生成的完整等待和恢复记录', () => {
  const item = fixture('OpenGod 的 Codex 提示正确。')
  const reason = 'Codex 请求限流'
  item.status = 'queued'
  item.wait = { kind: 'provider', due: 1000, reason }
  item.plan = ['检查（traceSample）']
  item.project!.completed = ['已处理 patchWord，继续复查']
  item.events = [reason + '，到期自动继续', '已自动恢复 · ' + reason, '已自动恢复 · privateToken'].map(
    (message, at) => ({ message, at })
  )
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /traceSample|patchWord|privateToken/)
  assert.ok(report.includes(`检查（${omitted}） — 已处理 ${omitted}，继续复查`))
  assert.ok(report.includes('等待原因：' + reason))
  assert.ok(report.includes(reason + '，到期自动继续'))
  assert.ok(report.includes('已自动恢复 · ' + reason))
  assert.ok(report.includes('OpenGod 的 Codex 提示正确。'))
})
