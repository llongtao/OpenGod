import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('句中遮盖完整错误码和中文诊断，保留相似标识符、业务词和后续结论', () => {
  const report = buildRunReport({
    spec: { title: 'Codex 复盘', goal: '检查 EACCES-43910、X-EACCES-4391 和 EACCES-4391-dev' },
    project: {
      previousBaselines: [{ output: 'EACCES-4391\nCodex\nENOENT' }],
      tests: [{ output: '数据库连接失败\n额度不足' }],
      completed: ['已展示额度不足提示']
    },
    results: [
      {
        text: '',
        checks: [
          { ok: false },
          {
            label: '复核',
            ok: false,
            detail: '评审发现 EACCES-4391 和 数据库连接失败，仍需修复。\n复测发现数据库连接失败及 ENOENT；建议复查。'
          }
        ]
      }
    ]
  } as unknown as Item)
  assert.ok(report.includes('Codex 复盘'))
  assert.ok(report.includes('检查 EACCES-43910、X-EACCES-4391 和 EACCES-4391-dev'))
  assert.ok(report.includes('已展示额度不足提示'))
  const review = report.split('复核（未通过）：')[1]
  assert.doesNotMatch(review, /EACCES-4391|数据库连接失败|ENOENT/)
  assert.match(review, /评审发现 .* 和 .*，仍需修复。\n复测发现.*；建议复查。/)
})

test('等待原因和完整调度事件即使与证据重合也保留，普通引用仍需遮盖', () => {
  const reasons = [
    'Codex 额度不足',
    'Codex 请求限流',
    '24 小时调用已达上限',
    '项目节流：每 15 分钟最多 2 次',
    '连续 3 次验收未通过，等待自动返工'
  ]
  const messages = reasons.flatMap((reason) => [reason + '，到期自动继续', '已自动恢复 · ' + reason])
  const item = {
    spec: { title: '限额复盘' },
    status: 'queued',
    wait: { kind: 'provider', reason: reasons[0], due: 3000 },
    project: { baseline: { output: [...reasons, ...messages, 'SECRET_LOG'].join('\n') } },
    results: [
      {
        text: '',
        checks: [{ ok: true }, { ok: true, label: '诊断', detail: '评审发现 Codex 额度不足，建议检查。' }]
      }
    ],
    events: [...messages, '已自动恢复 · SECRET_LOG', '评审记录 Codex 请求限流，需核实'].map(
      (message, at) => ({ at, message })
    )
  } as unknown as Item
  const report = buildRunReport(item)
  assert.ok(report.includes('等待原因：Codex 额度不足 · 预计恢复 1970-01-01T00:00:03.000Z'))
  assert.doesNotMatch(report, /评审发现 Codex 额度不足|评审记录 Codex 请求限流|SECRET_LOG/)
  // 派发后 wait 已清除，历史事件仍需保留原始原因。
  delete item.wait
  item.status = 'running'
  const history = buildRunReport(item).split('## 关键事件时间线（UTC）')[1]
  for (const message of messages) assert.ok(history.includes(' · ' + message + '\n'), message)
  assert.doesNotMatch(history, /SECRET_LOG/)
})

test('旧项目保留限流重试，非调度器生成的原因仍过滤原始证据', () => {
  const note = 'Codex 请求限流，稍后自动重试'
  const item = {
    spec: { title: '旧记录' },
    status: 'queued',
    due: 3000,
    note,
    project: { baseline: { output: 'Codex 请求限流\nPRIVATE_LOG' } },
    events: [{ at: 1, message: note }]
  } as Item
  const report = buildRunReport(item)
  assert.ok(report.includes('等待原因：' + note))
  assert.ok(report.includes('1970-01-01T00:00:00.001Z · ' + note))
  item.wait = { kind: 'provider', reason: 'Codex 请求限流 · PRIVATE_LOG', due: 3000 }
  assert.doesNotMatch(buildRunReport(item), /PRIVATE_LOG/)
})
