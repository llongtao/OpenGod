import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { prepareDeps, removeTree } from '../server/project-io.ts'

test('后台复制和清理依赖不会修改原有目录', async (t) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patrol-io-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const dep = 'node_modules/lib/index.cjs'
  const src = join(folder, 'src')
  const copy = join(folder, 'copy')
  mkdirSync(dirname(join(src, dep)), { recursive: true })
  writeFileSync(join(src, dep), 'module.exports=1')
  await prepareDeps(src, copy)
  assert.equal(readFileSync(join(copy, dep), 'utf8'), 'module.exports=1')
  writeFileSync(join(copy, dep), 'module.exports=2')
  await removeTree(copy)
  assert.ok(!existsSync(copy))
  assert.equal(readFileSync(join(src, dep), 'utf8'), 'module.exports=1')
})
