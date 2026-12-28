import test from 'node:test'
import assert from 'node:assert/strict'
import type { Item } from '../server/domain.ts'
import { workbench } from '../web/workbench.ts'

function item(id: string, updated: number, status: Item['status']): Item {
  const failures = status === 'blocked' ? 3 : 0
  return {
    id, updated, status, created: updated, origin: 'web', rev: 1,
    spec: { title: id, goal: '准备跟进草稿', criteria: [] },
    stage: 'plan', plan: [], runs: failures, errors: failures, repairs: 0,
    due: 0, note: '', feedback: '', results: [], events: []
  }
}

for (const count of [7, 12]) {
  test(`${count} 件更新的排队事项不会挤掉需处理的草稿`, () => {
    const draft = item('维修跟进', 0, 'blocked')
    const queue = Array.from({ length: count }, (_, n) => item(String(n), n + 1, 'queued'))
    const home = workbench([...queue, draft])
    assert.deepEqual(home.blocked, [draft])
    assert.deepEqual(home.recent, queue.slice(-7).reverse())
    assert.deepEqual(home.active, queue)
    assert.deepEqual(home.pending, [])
  })
}

test('需处理列出全部受阻事项，恢复或终止后只移出对应事项', () => {
  const drafts = Array.from({ length: 9 }, (_, n) => item(String(n), n, 'blocked'))
  assert.deepEqual(workbench(drafts).blocked, drafts)
  drafts[0].status = 'queued'
  drafts[1].status = 'stopped'
  drafts[2].status = 'passed'
  assert.deepEqual(workbench(drafts).blocked, drafts.slice(3))
})
