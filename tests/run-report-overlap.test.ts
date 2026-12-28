import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('补丁和日志中的同词不遮盖业务描述及限额等待和恢复', () => {
  const reason = 'Codex 额度不足'
  const item = {
    spec: { title: 'Codex 运行中心', goal: '展示 Codex 调用' },
    status: 'queued',
    wait: { kind: 'quota', reason, due: 3000 },
    plan: ['检查 Codex 额度'],
    project: {
      completed: ['已展示额度不足提示'],
      baseline: { output: '额度不足\n已自动恢复\nPRIVATE_LOG' }
    },
    results: [
      {
        text: '--- a/a\n+++ b/a\n@@ -1,2 +1,3 @@\n 检查结果\n-old\n+Codex\n+PRIVATE_PATCH\n',
        checks: [
          { ok: true, detail: '到期自动继续' },
          { ok: true, label: '检查结果正确', detail: 'Codex 提示正确\n引用 PRIVATE_LOG\nPRIVATE_PATCH' }
        ]
      }
    ],
    events: [
      { at: 1, message: reason + '，到期自动继续' },
      { at: 2, message: '已自动恢复 · ' + reason }
    ]
  } as unknown as Item
  const report = buildRunReport(item)
  for (const text of [
    'Codex 运行中心',
    '展示 Codex 调用',
    '等待原因：' + reason,
    '检查 Codex 额度 — 已展示额度不足提示',
    '检查结果正确',
    'Codex 提示正确',
    ...item.events.map((e) => e.message)
  ]) assert.ok(report.includes(text), text)
  assert.doesNotMatch(report, /PRIVATE/)
})
