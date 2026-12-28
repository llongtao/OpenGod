import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyTest } from '../server/project-test.ts'

test('间接构建脚本的成功标记不能证明运行了测试', () => {
  for (const log of ['✔ Build complete', 'PASS compilation', 'Build pass 1']) {
    const run = classifyTest('npm test', 0, log)
    assert.equal(run.classification, 'unknown', log)
    assert.equal(run.ok, false)
  }
  assert.equal(classifyTest('npm test', 0, 'PASS example.test.js\nTests: 1 passed').ok, true)
})

test('脚本吞掉沙箱和工具错误时，即使另有通过记录也阻塞', () => {
  for (const error of [
    'sandbox-exec: sandbox_apply: Operation not permitted',
    'sh: vitest: command not found',
    'sh: jest: not found',
    'spawn npm ENOENT',
    'python3: No module named pytest'
  ]) {
    for (const log of [error + '\npass 1', 'ℹ pass 1\n' + error]) {
      const run = classifyTest('npm test', 0, log)
      assert.equal(run.classification, 'environment', log)
      assert.equal(run.ok, false)
    }
  }
})
