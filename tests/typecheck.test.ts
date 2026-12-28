import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// Node's TypeScript loader strips types. Run the same static check in each
// OpenGod snapshot, including regression tests contributed by the candidate.
test('OpenGod 源码和新增测试均须通过 TypeScript 检查', () => {
  const tsc = fileURLToPath(import.meta.resolve('typescript/bin/tsc'))
  const result = spawnSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    timeout: 90000
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, (result.stdout + result.stderr).slice(-3000))
})
