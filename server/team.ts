import type { DatabaseSync } from 'node:sqlite'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { executeText, inspect, readDevinBalance, type Provider, type Availability } from './team-cli.ts'
import type { Item } from './domain.ts'
import type { Meter } from './meter.ts'
export const names = { codex: 'Codex', devin: 'Devin', gemini: 'Gemini' }
const all = Object.keys(names) as Provider[]
function collaborative(i: Item) {
  return i.origin === '手动协作' && !i.project && !i.spec.source && !i.thread?.lookup && !i.thread?.pulse?.web
}
export function priority(i: Item, author?: Provider, enabled: Provider[] = all): Provider[] {
  if (!collaborative(i)) return enabled.includes('codex') ? ['codex'] : []
  // A deliberately selected single agent uses a fresh session to review.
  // Quota failures never turn a multi-agent review into a self-review.
  if (enabled.length <= 1) return [...enabled]
  const order: Provider[] =
    i.stage === 'review'
      ? (['codex', 'gemini', 'devin'].filter((k) => k !== author) as Provider[])
      : i.stage === 'plan'
        ? ['devin', 'gemini', 'codex']
        : /清单|归类|提取|去重|排查|校对/.test(i.spec.title) &&
            !/PPT|幻灯|文案|演讲|汇报/i.test(i.spec.title)
          ? ['devin', 'gemini', 'codex']
          : ['gemini', 'devin', 'codex']
  const eligible = order.filter((p) => enabled.includes(p))
  const retry = i.errors % eligible.length
  return [...eligible.slice(retry), ...eligible.slice(0, retry)]
}
export class Team {
  private epoch = 0
  private balance?: { daily: number; weekly: number; at: number }
  private refreshing?: Promise<void>
  db: DatabaseSync
  root: string
  queries: Partial<Record<Provider, Promise<Availability>>> = {}
  status: Partial<Record<Provider, Availability>> = {}
  constructor(db: DatabaseSync, root: string) {
    this.db = db
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    db.exec(`CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY,item TEXT,stage TEXT,provider TEXT);
 CREATE INDEX IF NOT EXISTS owner_stage ON handoffs(item,stage);
 CREATE TABLE IF NOT EXISTS consumption(id TEXT PRIMARY KEY,provider TEXT,started INTEGER,input INTEGER,output INTEGER,cached INTEGER,thinking INTEGER,total INTEGER);`)
  }
  get automatic() {
    return !!this.db.prepare("SELECT 1 FROM settings WHERE key='team'").get()
  }
  get metering() {
    return !this.db.prepare("SELECT 1 FROM settings WHERE key='noMeter'").get()
  }
  enabled(p: Provider) {
    return !this.db.prepare('SELECT 1 FROM settings WHERE key=?').get('disabled:' + p)
  }
  private allowed(i: Item): Provider[] {
    const pool: Provider[] = this.automatic && collaborative(i) ? all : ['codex']
    return pool.filter((p) => this.enabled(p))
  }
  hold(i: Item) {
    if (this.allowed(i).length) return
    return this.automatic && collaborative(i)
      ? '所有 Agent 已关闭，在运行设置中开启任意一个后自动继续'
      : '此事项需要 Codex，在运行设置中开启后自动继续'
  }
  set(name: 'automatic' | 'metering' | Provider, on: boolean) {
    if (name !== 'automatic' && name !== 'metering') {
      this.db
        .prepare(
          on ? 'DELETE FROM settings WHERE key=?' : "INSERT OR IGNORE INTO settings VALUES(?,'1')"
        )
        .run('disabled:' + name)
      if (!on) {
        delete this.status[name]
        if (name === 'devin') this.balance = undefined
      }
      return
    }
    if (name === 'metering' && !on) this.epoch++
    const key = name === 'automatic' ? 'team' : 'noMeter'
    this.db
      .prepare(
        (name === 'automatic' ? on : !on)
          ? "INSERT OR IGNORE INTO settings VALUES(?,'1')"
          : 'DELETE FROM settings WHERE key=?'
      )
      .run(key)
  }
  async check(p: Provider): Promise<Availability> {
    if (!this.enabled(p)) return { ready: false, detail: '已关闭', at: Date.now() }
    return (this.queries[p] ??= inspect(p, this.root)
      .then((result) => {
        if (this.enabled(p)) this.status[p] = result
        return result
      })
      .finally(() => delete this.queries[p]))
  }
  async refresh() {
    return (this.refreshing ??= Promise.all(
      all.map(async (p) => {
        if (!this.enabled(p)) return
        const status = await this.check(p)
        if (p === 'devin' && this.enabled(p)) {
          const value = status.ready ? await readDevinBalance() : undefined
          this.balance = value && this.enabled(p) ? { ...value, at: Date.now() } : undefined
        }
      })
    )
      .then(() => {})
      .finally(() => {
        this.refreshing = undefined
      }))
  }
  itemUsage() {
    const rows = this.db
      .prepare(
        `
      SELECT a.item, c.provider, count(*) calls, count(c.total) known, sum(c.total) total
      FROM consumption c JOIN attempts a ON a.id=c.id GROUP BY a.item,c.provider
      ORDER BY min(c.started)
    `
      )
      .all()
    type Stats = { calls: number; known: number; total: number | null }
    const byItem: Record<string, Stats & { providers: (Stats & { name: string })[] }> =
      Object.create(null)
    for (const row of rows) {
      const stats = (byItem[String(row.item)] ??= { calls: 0, known: 0, total: null, providers: [] })
      const calls = Number(row.calls),
        known = Number(row.known),
        total = row.total === null ? null : Number(row.total)
      stats.calls += calls
      stats.known += known
      if (total !== null) stats.total = (stats.total ?? 0) + total
      stats.providers.push({ name: names[row.provider as Provider], calls, known, total })
    }
    return byItem
  }
  state() {
    const stats = this.db
      .prepare(
        'SELECT provider,count(*) calls,count(total) known,sum(input) input,sum(output) output,sum(cached) cached,sum(thinking) thinking,sum(total) total FROM consumption GROUP BY provider'
      )
      .all()
    return {
      automatic: this.automatic,
      metering: this.metering,
      providers: all.map((id) => ({
        id,
        name: names[id],
        enabled: this.enabled(id),
        balance: id === 'devin' && this.status[id]?.ready ? this.balance : undefined,
        status: this.status[id],
        usage: stats.find((x) => x.provider === id) as
          | {
              calls: number
              known: number
              input: number | null
              output: number | null
              cached: number | null
              thinking: number | null
              total: number | null
            }
          | undefined
      }))
    }
  }
  begin(id: string, provider: Provider) {
    if (!this.metering) return
    const epoch = this.epoch
    this.db
      .prepare('INSERT OR IGNORE INTO consumption(id,provider,started) VALUES(?,?,?)')
      .run(id, provider, Date.now())
    return (m?: Meter) => {
      if (m && epoch === this.epoch && this.metering)
        this.db
          .prepare(
            'UPDATE consumption SET input=?,output=?,cached=?,thinking=?,total=? WHERE id=? AND total IS NULL'
          )
          .run(m.input, m.output, m.cached, m.thinking, m.total, id)
    }
  }
  async run(
    i: Item,
    signal: AbortSignal,
    started: (pid: number, provider?: string) => void,
    codex: (start: (pid: number) => void) => Promise<unknown>
  ) {
    const id = i.attempt!
    const shared = collaborative(i)
    const author = this.db
      .prepare("SELECT provider FROM handoffs WHERE item=? AND stage='work' ORDER BY rowid DESC LIMIT 1")
      .get(i.id)?.provider as Provider | undefined
    const order = priority(i, author, this.allowed(i))
    for (const p of order) {
      if (!this.allowed(i).includes(p)) continue
      if ((shared || this.automatic || i.thread) && !(await this.check(p)).ready) continue
      signal.throwIfAborted()
      // A switch may change while a quota probe is running. Check again immediately before launch.
      if (!priority(i, author, this.allowed(i)).includes(p)) continue
      let record: ReturnType<Team['begin']>
      const start = (pid: number) => {
        if (shared) this.db.prepare('INSERT INTO handoffs VALUES(?,?,?,?)').run(id, i.id, i.stage, p)
        started(pid, names[p])
        if (p !== 'codex') record = this.begin(id, p)
      }
      if (p === 'codex') return codex(start)
      const dir = join(this.root, id)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      try {
        const result = await executeText(p, i, dir, signal, start, (m) => record?.(m))
        signal.throwIfAborted()
        writeFileSync(join(dir, 'result.tmp'), JSON.stringify(result))
        renameSync(join(dir, 'result.tmp'), join(dir, 'result.json'))
        return result
      } catch (e) {
        const reason =
          e instanceof Error && e.message.startsWith('请先在 ') ? e.message : '未能交付有效结果'
        throw Error(names[p] + ' · ' + reason)
      }
    }
    throw Error(this.hold(i) ?? '暂无可核实的订阅或免费额度')
  }
}
export type TeamView = ReturnType<Team['state']>
