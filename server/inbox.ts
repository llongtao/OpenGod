import { openSync, closeSync, constants, fstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { hash, specSchema } from './domain.ts'
import type { Engine } from './engine.ts'

export function scan(engine: Engine, dir: string, origin = '反馈目录') {
  const issues: string[] = []
  const ids: string[] = []
  const files = readdirSync(dir, { withFileTypes: true }).filter(
    (f) => f.isFile() && f.name.endsWith('.json')
  )
  if (files.length > 50) throw Error('反馈目录最多 50 个 JSON 文件')
  for (const file of files) {
    try {
      const fd = openSync(
        join(dir, file.name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      let raw: string
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.size > 48000 || stat.nlink !== 1) throw Error()
        raw = readFileSync(fd, 'utf8')
      } finally {
        closeSync(fd)
      }
      const spec = specSchema.parse(JSON.parse(raw))
      ids.push(engine.create(spec, 'feedback:' + hash(JSON.stringify(spec)), origin).id)
    } catch {
      issues.push(file.name)
    }
  }
  return { ids, issues }
}
