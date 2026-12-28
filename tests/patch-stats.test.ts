import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTwoFilesPatch } from 'diff'
import { patchStats } from '../web/patch-stats.ts'

test('多区块只算一个文件，跨文件汇总时忽略文件头和上下文', () => {
  const middle = '保持原样\n'.repeat(20)
  const edited = createTwoFilesPatch('a/main', 'b/main', '旧\n' + middle + '末行\n', '新\n' + middle)
  const added = createTwoFilesPatch('/dev/null', 'b/notes', '', '第一行\n\n第三行\n')
  assert.deepEqual(patchStats(edited + added), { files: 2, additions: 4, deletions: 2 })
})

test('统计删除的空行和形似补丁头的正文，忽略无末尾换行标记', () => {
  const patch = createTwoFilesPatch('a/text', 'b/text', '\n-- old', '++ new')
  assert.deepEqual(patchStats(patch), { files: 1, additions: 1, deletions: 2 })
})

test('空补丁与新增空文件的文件数不同', () => {
  assert.deepEqual(patchStats(''), { files: 0, additions: 0, deletions: 0 })
  const empty = createTwoFilesPatch('/dev/null', 'b/empty', '', '')
  assert.deepEqual(patchStats(empty), { files: 1, additions: 0, deletions: 0 })
})

test('同一文件的不同版本独立统计，回看旧版不累加', () => {
  const first = createTwoFilesPatch('a/item', 'b/item', 'A\n', 'A\nB\nC\n')
  const second = createTwoFilesPatch('a/item', 'b/item', 'A\nB\nC\n', 'A\nB\n')
  assert.deepEqual(patchStats(first), { files: 1, additions: 2, deletions: 0 })
  assert.deepEqual(patchStats(second), { files: 1, additions: 0, deletions: 1 })
  assert.deepEqual(patchStats(first), { files: 1, additions: 2, deletions: 0 })
})
