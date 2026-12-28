import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunReport } from '../web/run-report.ts'
import { buildRunCenter } from '../web/run-center.ts'

test('历史评审和事件中的不同版本快照均脱敏', () => {
  const old = '/local data/runs/first-id/snapshot'
  const snapshot = '/local data/runs/second-id/snapshot'
  const item = {
    spec: { title: '复盘' },
    project: { snapshot, base: '/local data/projects/id/base' },
    results: [old, snapshot].map((path, time) => ({
      time, text: '', sha: '',
      checks: [
        { label: '复测', ok: true, detail: '' },
        { label: '评审', ok: true, detail: '已检查 ' + path + '/main.ts' }
      ]
    })),
    events: [{ at: 1, message: '已恢复 ' + old + ' 并核对 ' + snapshot }]
  } as Item
  const report = buildRunReport(item)
  assert.doesNotMatch(report, /local data|first-id|second-id|snapshot/)
  assert.equal(report.split('已检查 [内部目录]/main.ts').length, 3)
  assert.ok(report.includes('已恢复 [内部目录] 并核对 [内部目录]'))
})

test('实际调用上限扣除基线阻塞和纯复测，代码失败仍允许规划', () => {
  const item = {
    spec: { title: '测试' },
    runs: 3,
    project: {
      previousBaselines: [{ ok: false, classification: 'environment' }],
      baseline: { ok: false, classification: 'code' }
    },
    events: [{ at: 1, message: '重新验证已保存的候选快照' }]
  } as Item
  assert.equal(buildRunCenter([item], 1).groups[0].rows[0].calls, 1)
  assert.match(buildRunReport(item), /实际调用最多 1 次（准确次数未记录）/)
  item.runs = 1
  item.events = []
  item.project!.baseline = undefined
  assert.match(buildRunReport(item), /实际调用 0 次/)
})
