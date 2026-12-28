import { cpSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
export function packRuntime(root, notices) {
  // Allowlist runtime assets. No project snapshots, user profiles, chat grants, caches or test logs.
  const copy = (from, to = from) => cpSync(from, join(root, to), { recursive: true })
  for (const name of readdirSync('server')) if (/^[a-z-]+\.ts$/.test(name)) copy('server/' + name)
  for (const file of [
    'package.json',
    'LICENSE',
    'dist/index.html',
    'dist/app.js',
    'dist/app.css',

    'examples/feedback/export.json',
    'examples/feedback/midnight.json'
  ])
    copy(file)
  cpSync('LICENSE', join(notices, 'OpenGod-LICENSE'))
  const deps = JSON.parse(readFileSync('package-lock.json')).packages
  const packed = new Set()
  function pack(name) {
    if (packed.has(name)) return
    packed.add(name)
    const key = 'node_modules/' + name
    if (!/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(name) || !deps[key] || deps[key].dev)
      throw Error('未知运行依赖')
    copy(key)
    for (const child of Object.keys(deps[key].dependencies || {})) pack(child)
  }
  for (const name of ['diff', 'ignore', 'quickjs-emscripten', 'zod', 'playwright-core']) pack(name)
  for (const name of ['lucide-react', 'react', 'react-dom', 'scheduler', 'playwright-core'])
    cpSync('node_modules/' + name + '/LICENSE', join(notices, name + '-LICENSE'))
}
