import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, dirname, basename, relative, isAbsolute } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { codexDirectories } from './project-history.ts'
import { activityScore } from './activity-rank.ts'
import { hash } from './domain.ts'

type Source = 'Codex' | 'Devin' | 'Gemini'
type RecordRef = { source: Source; cwd: string; at: number; id: string }
export type ActiveProject = {
  root: string
  name: string
  sources: Source[]
  sessions: number
  last: number
  score: number
  id: string
}
const markers = [
  'package.json',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
  'Makefile',
  'project.godot',
  'pom.xml',
  'ProjectSettings/ProjectVersion.txt'
]
async function projectRoot(cwd: string, home: string) {
  if (!isAbsolute(cwd) || cwd.startsWith('//') || /[\u0000-\u001f]/.test(cwd)) return
  const resolved = await realpath(cwd).catch(() => null)
  if (!resolved) return
  let dir = resolved
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return
  const checked = dir.startsWith(home + '/') ? '/' + relative(home, dir) : dir
  if (
    /\/(?:\.[^/]+|node_modules|private|tmp|Library|System|dist|build|artifacts|vendor)(?:\/|$)/.test(
      checked
    )
  )
    return
  for (let n = 0; n < 5 && dir !== home && dir.split('/').length >= 4; n++, dir = dirname(dir)) {
    for (const key of markers) if ((await lstat(join(dir, key)).catch(() => null))?.isFile()) return dir
    if (await lstat(join(dir, '.git')).catch(() => null)) return
  }
}
export async function inventory(
  refs: AsyncIterable<RecordRef> | RecordRef[],
  home: string,
  now: number
) {
  const rows = new Map<string, { last: number; sources: Set<Source>; ids: Set<string> }>()
  const paths = new Map<string, string | undefined>()
  for await (const ref of refs) {
    if (!Number.isFinite(ref.at) || ref.at <= 0 || ref.at < now - 90 * 86400000) continue
    if (!paths.has(ref.cwd)) paths.set(ref.cwd, await projectRoot(ref.cwd, home))
    const root = paths.get(ref.cwd)
    if (!root) continue
    const row = rows.get(root) ?? { last: 0, sources: new Set<Source>(), ids: new Set<string>() }
    row.last = Math.max(row.last, Math.min(ref.at, now))
    row.ids.add(ref.source + ':' + ref.id)
    row.sources.add(ref.source)
    rows.set(root, row)
  }
  const out: ActiveProject[] = []
  for (const [root, { last, sources, ids }] of rows) {
    const stat = await lstat(root).catch(() => null)
    if (!stat?.isDirectory()) continue
    out.push({
      root,
      name: basename(root),
      sources: [...sources].sort(),
      sessions: ids.size,
      last,
      score: activityScore(last, ids.size, sources.size, now),
      id: hash(JSON.stringify([root, stat.dev, stat.ino]))
    })
  }
  return out.sort((a, b) => b.score - a.score || b.last - a.last || a.root.localeCompare(b.root))
}
async function* agentDirectories(home: string, signal: AbortSignal): AsyncGenerator<RecordRef> {
  for await (const ref of codexDirectories(join(home, '.codex'), signal))
    yield { ...ref, source: 'Codex' }
  for (const [source, file, query] of [
    [
      'Devin',
      '.local/share/devin/cli/sessions.db',
      'SELECT id,working_directory AS path,last_activity_at AS at FROM sessions WHERE hidden=0 ORDER BY last_activity_at DESC LIMIT 2000'
    ],
    [
      'Gemini',
      '.gemini/antigravity-cli/conversation_summaries.db',
      'SELECT conversation_id AS id,workspace_uris AS path,last_user_input_time AS at FROM conversation_summaries WHERE COALESCE(non_top_level,0)=0 ORDER BY last_user_input_time DESC LIMIT 2000'
    ]
  ] as const) {
    signal.throwIfAborted()
    const path = join(home, file)
    if (!(await lstat(path).catch(() => null))?.isFile()) continue
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;')
      const rows = db.prepare(query).all()
      db.close()
      db = undefined
      for (const row of rows) {
        try {
          const dirs = source === 'Gemini' ? JSON.parse(String(row.path)) : [row.path]
          if (!Array.isArray(dirs)) continue
          for (const d of dirs) {
            if (typeof d !== 'string') continue
            const cwd = source === 'Gemini' ? fileURLToPath(d) : d
            const at = source === 'Gemini' ? Date.parse(String(row.at)) : Number(row.at) * 1000
            yield { source, cwd, at, id: String(row.id) }
          }
        } catch {
          /* Invalid or unsupported workspace */
        }
      }
    } catch {
      /* The other sources remain usable if this client changes schema. */
    } finally {
      db?.close()
    }
  }
}
export function discoverProjects(signal: AbortSignal, home = homedir(), now = Date.now()) {
  return inventory(agentDirectories(home, signal), home, now)
}

// Keep the index in memory. Discovering a folder never grants permission to run its code.
export class ProjectIndex {
  rows: ActiveProject[] = []
  private request?: AbortController
  private next = 0
  private scan: typeof discoverProjects
  constructor(scan = discoverProjects) {
    this.scan = scan
  }
  get scanning() {
    return !!this.request
  }
  clear() {
    this.request?.abort()
    this.request = undefined
    this.rows = []
    this.next = 0
  }
  async refresh(enabled: boolean, now = Date.now()) {
    if (!enabled) {
      this.clear()
      return
    }
    if (this.request || now < this.next) return
    const run = new AbortController()
    this.request = run
    try {
      const rows = await this.scan(run.signal)
      if (!run.signal.aborted) this.rows = rows
    } catch {
      if (!run.signal.aborted) this.rows = []
    } finally {
      if (this.request === run) {
        this.request = undefined
        this.next = now + 300_000
      }
    }
  }
}
export function recommend(
  rows: ActiveProject[],
  busy: string[],
  previous: { root: string; updated: number }[]
) {
  return rows.find(
    (p) =>
      !busy.some((r) => r === p.root || r.startsWith(p.root + '/') || p.root.startsWith(r + '/')) &&
      !previous.some((r) => r.root === p.root && r.updated >= p.last)
  )
}
