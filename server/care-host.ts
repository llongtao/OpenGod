import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  utimesSync,
  type Stats
} from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads'
import type { DatabaseSync } from 'node:sqlite'
import type { Engine } from './engine.ts'
import type { Item } from './domain.ts'

export type Reading = { free: number; total: number }
export type Savings = { files: number; bytes: number; skipped: number }
export type CarePort = {
  db: DatabaseSync
  paused(): boolean
  sample(): Promise<Reading>
  compact(signal: AbortSignal): Promise<Savings>
  review(episode: string, before: Reading, after: Reading, result: Savings): string
}

// Only completed jobs against this installation, never the selected project's
// files, user downloads, live runs, source snapshots, evidence or other apps.
const installation = dirname(dirname(fileURLToPath(import.meta.url)))
export function eligibleCaches(items: Item[], home: string) {
  const roots = new Set<string>()
  for (const i of items) {
    const p = i.project
    if (
      !p ||
      i.attempt ||
      !['passed', 'stopped'].includes(i.status) ||
      !/^[0-9a-f-]{36}$/.test(i.id) ||
      p.config.root !== installation
    )
      continue
    const root = join(home, 'projects', i.id)
    if (p.base === join(root, 'base')) roots.add(join(root, 'node_modules'))
  }
  return [...roots].sort()
}

function apfs(home: string) {
  if (process.platform !== 'darwin') return false
  const opts = { encoding: 'utf8', timeout: 5000, stdio: 'pipe' } as const
  const dev = execFileSync('/bin/df', ['-Pk', home], opts).trim().split('\n').at(-1)?.split(/\s+/)[0]
  if (!dev || !/^\/dev\/disk[0-9s]+$/.test(dev)) return false
  const input = execFileSync('/usr/sbin/diskutil', ['info', '-plist', dev], opts)
  return (
    execFileSync('/usr/bin/plutil', ['-extract', 'FilesystemType', 'raw', '-'], {
      ...opts,
      input
    }).trim() === 'apfs'
  )
}

function compact(home: string, roots: string[], flag: Int32Array) {
  if (!apfs(home)) throw Error('仅支持 APFS')
  const device = lstatSync(home).dev
  const totals: Savings = { files: 0, bytes: 0, skipped: 0 }
  const stopped = () => Atomics.load(flag, 0) !== 0
  const seen = new Map<string, string>()
  const same = (a: Stats, b: Stats) =>
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.ctimeMs === b.ctimeMs &&
    a.size === b.size &&
    a.mode === b.mode &&
    a.nlink === b.nlink
  function inspect(path: string) {
    const s = lstatSync(path)
    if (
      s.dev !== device ||
      !s.isFile() ||
      s.nlink !== 1 ||
      s.uid !== process.getuid!() ||
      s.mode & 0o7000 ||
      s.size < 256 * 1024 ||
      s.size > 32 * 1024 * 1024 ||
      realpathSync(path) !== path
    )
      return
    return s
  }
  function consider(root: string, path: string) {
    const dest = inspect(path)
    if (!dest) return
    const bytes = readFileSync(path)
    const key = JSON.stringify([
      relative(root, path),
      dest.mode,
      dest.gid,
      dest.size,
      createHash('sha256').update(bytes).digest('hex')
    ])
    const source = seen.get(key)
    if (!source) {
      seen.set(key, path)
      return
    }
    const original = inspect(source)
    if (!original || original.ino === dest.ino || !readFileSync(source).equals(bytes)) {
      totals.skipped++
      return
    }
    const tmp = join(dirname(path), '.opengod-' + randomUUID())
    let installed = false
    try {
      // cp -c uses copy-on-write when available. No hard links, no writes to the
      // reference file. Keep the destination intact until comparison succeeds.
      execFileSync('/bin/cp', ['-cp', source, tmp], { timeout: 5000, stdio: 'pipe' })
      utimesSync(tmp, dest.atime, dest.mtime)
      const clone = inspect(tmp)
      const current = inspect(path)
      if (
        !clone ||
        clone.mode !== dest.mode ||
        clone.gid !== dest.gid ||
        clone.ino === original.ino ||
        !readFileSync(tmp).equals(bytes) ||
        !current ||
        !same(dest, current) ||
        stopped()
      ) {
        totals.skipped++
        return
      }
      renameSync(tmp, path)
      installed = true
      totals.files++
      totals.bytes += dest.size
    } finally {
      if (!installed && lstatSync(tmp, { throwIfNoEntry: false })?.isFile()) unlinkSync(tmp)
    }
  }
  function walk(root: string, dir: string) {
    if (stopped()) return
    const stat = lstatSync(dir)
    if (
      !stat.isDirectory() ||
      stat.dev !== device ||
      stat.uid !== process.getuid!() ||
      realpathSync(dir) !== dir
    )
      return
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (stopped()) return
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue
      const path = join(dir, e.name)
      try {
        if (e.isDirectory()) walk(root, path)
        else if (e.isFile() && /\.(js|cjs|mjs|ts|map|json|wasm)$/.test(e.name)) consider(root, path)
      } catch {
        totals.skipped++
      }
    }
  }
  for (const root of roots) {
    try {
      walk(root, root)
    } catch {
      totals.skipped++
    }
  }
  return totals
}

if (!isMainThread && workerData?.module === import.meta.url) {
  parentPort!.postMessage(compact(workerData.home, workerData.roots, workerData.flag))
}
function run(home: string, roots: string[], signal: AbortSignal) {
  return new Promise<Savings>((resolve, reject) => {
    signal.throwIfAborted()
    const flag = new Int32Array(new SharedArrayBuffer(4))
    const worker = new Worker(new URL(import.meta.url), {
      execArgv: [],
      workerData: { module: import.meta.url, home, roots, flag }
    })
    const stop = () => Atomics.store(flag, 0, 1)
    signal.addEventListener('abort', stop, { once: true })
    let result: Savings | undefined
    worker.once('message', (m) => (result = m))
    worker.once('error', () => reject(Error('依赖检查失败')))
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', stop)
      if (!result || code || signal.aborted) reject(Error('依赖检查未完成'))
      else resolve(result)
    })
  })
}

export function careHost(engine: Engine): CarePort {
  const home = realpathSync(engine.store!)
  const paused = () => engine.paused || engine.stopped
  return {
    db: engine.db,
    paused,
    async sample() {
      const s = await statfs(home)
      const total = s.bsize * s.blocks,
        free = s.bsize * s.bavail
      if (
        !Number.isSafeInteger(total) ||
        total <= 0 ||
        !Number.isSafeInteger(free) ||
        free < 0 ||
        free > total
      )
        throw Error('无法读取可用空间')
      return { free, total }
    },
    async compact(signal) {
      if (paused()) throw Error('已暂停')
      return run(home, eligibleCaches(engine.list(), home), signal)
    },
    review(id, before, after, r) {
      if (paused()) throw Error('已暂停')
      const gib = (n: number) => (n / 1073741824).toFixed(2) + ' GiB'
      return engine.create(
        {
          title: '主动照看 · 存储空间复盘',
          goal:
            '用不超过 200 字汇总本次自动检查和处理，判断是否仍低于 10% 并说明下一步。无需向用户提问。没有授权任何进一步清理。' +
            '本机数据盘总量 ' +
            gib(before.total) +
            '，操作前可用 ' +
            gib(before.free) +
            '，操作后可用 ' +
            gib(after.free) +
            '。' +
            '仅对 OpenGod 自有历史依赖缓存做了独立副本优化，逐字节核对 ' +
            r.files +
            ' 个文件，涉及逻辑大小 ' +
            gib(r.bytes) +
            '，跳过或异常 ' +
            r.skipped +
            ' 项。' +
            '低于 10% 触发，达到 12% 解除，每 15 分钟复查。操作前后差值可能受其他进程影响，不代表实际回收量。',
          criteria: [
            '区分处理的逻辑大小、实际可用量及其变化，不宣称精确回收。',
            '依据数据说明是否解除，勿假设个人文件用途或代用户执行额外操作。'
          ]
        },
        'care:storage:' + id,
        '主动照看'
      ).id
    }
  }
}
