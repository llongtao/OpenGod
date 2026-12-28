import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'

test('工作副本路径和跨版引用的日志、补丁不进入报告', () => {
  const item = {
    spec: { title: '复盘', goal: '修复显示' },
    plan: ['检查页面'],
    project: {
      snapshot: '/local data/runs/current/snapshot',
      completed: ['已修复\n+SECRET_PATCH\nSECRET_TEST'],
      baseline: { output: 'line one\nSECRET_BASE' },
      tests: [{ output: 'SECRET_TEST' }]
    },
    results: [
      {
        text: '--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-old\n+SECRET_PATCH\n',
        checks: [{ ok: true, detail: 'SECRET_DETAIL' }]
      },
      {
        text: '',
        checks: [
          { ok: true },
          {
            ok: true,
            label: '显示',
            detail:
              '已检查 /local data/runs/old/work/main.ts\n引用 SECRET_PATCH\n引用 SECRET_TEST\n引用 SECRET_DETAIL'
          }
        ]
      }
    ],
    events: [
      { at: 1, message: '已恢复 runs/old/work' },
      { at: 2, message: '引用 SECRET_BASE' }
    ]
  } as unknown as Item
  const report = buildRunReport(item)
  assert.match(report, /已检查 \[内部目录\]\/main.ts/)
  assert.match(report, /已恢复 \[内部目录\]/)
  assert.match(report, /已修复/)
  assert.doesNotMatch(report, /SECRET|local data|runs\/old|@@/)
})

test('无原始证据的旧数据也过滤代码块、日志和补丁段', () => {
  const item = {
    spec: { title: '旧项目', goal: '检查\n```diff\nSECRET\n```' },
    project: { completed: ['已完成\n测试输出：SECRET'] },
    events: [
      { at: 1, message: '验收\ndiff --git a/a b/a\nSECRET' },
      { at: 2, message: '已检查 C:\\data\\runs\\old\\work\\main.ts' }
    ]
  } as Item
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /SECRET|diff --git|runs|data/)
  assert.match(report, /已完成/)
})
