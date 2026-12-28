import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item } from '../server/domain.ts'
import { buildRunCenter } from '../web/run-center.ts'

function local(title: string, root: string) {
  return {
    id: '1',
    spec: { title },
    project: { config: { root } },
    status: 'running',
    stage: 'work',
    created: 1,
    updated: 2
  } as Item
}

test('标题前缀跨过 Σ 时保持匹配，兼容两种小写形式', () => {
  const item = local('ΚΟΣΜΟΣ', '/app')
  for (const query of ['ΚΟ', 'ΚΟΣ', 'ΚΟΣΜ', ' κος ', 'κοσ', 'Μοσ']) {
    assert.equal(buildRunCenter([item], 3, { query }).resultCount, 1, query)
  }
  assert.equal(buildRunCenter([item], 3, { query: 'ΚΟΣΝ' }).resultCount, 0)
})

test('项目路径也支持以 Σ 结尾的子串查询', () => {
  const item = local('任务', '/app/ΝΗΣΟΣ')
  assert.equal(buildRunCenter([item], 3, { query: 'ΝΗΣ' }).resultCount, 1)
})
