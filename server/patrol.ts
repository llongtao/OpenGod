import type { ProjectLearning } from './project-history.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { Conflict } from './engine.ts'
import { terminal, type Item } from './domain.ts'
import type { PatrolHost, ScanResult } from './patrol-host.ts'

const request = z
  .strictObject({
    root: z.string().min(1).max(4096),
    fingerprint: z.string().length(64),
    audit: z.boolean(),
    history: z.boolean().optional(),
    apply: z.boolean(),
    repeat: z.boolean().default(false),
    chain: z.boolean().default(false)
  })
  .refine((o) => !o.history || o.audit)
  .refine((o) => !o.chain || (o.repeat && o.audit && o.apply))
export const chainLimit = 3
type RecordState = Omit<z.infer<typeof request>, 'fingerprint'> & {
  learning?: ProjectLearning
  round?: number
  follow?: string
  id: string
  identity: string
  branch: string
  created: number
  updated: number
  next: number | null
  status: 'queued' | 'checking' | 'tracking' | 'clean' | 'unverified' | 'blocked' | 'passed' | 'stopped'
  note: string
  digest?: string
  pending?: ScanResult['kind']
  seen: string[]
  source?: 'suite' | 'audit'
  itemId?: string
  itemStatus?: Item['status']
  links: string[]
}

export class Patrol {
  private host: Omit<PatrolHost, 'version' | 'metadata'> &
    Partial<Pick<PatrolHost, 'version' | 'metadata'>>
  private records = new Map<string, RecordState>()
  // Only the host can issue a submit callback. Never serialize it or the host's diagnostics.
  private confirmations = new Map<
    string,
    Pick<Extract<ScanResult, { kind: 'confirmed' }>, 'submit' | 'source' | 'dispose'>
  >()
  private flight?: { id: string; controller: AbortController }
  private closed = false

  constructor(host: PatrolHost) {
    this.host = host
    const db = host.engine.db
    db.exec('CREATE TABLE IF NOT EXISTS patrols (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    for (const row of db.prepare('SELECT data FROM patrols ORDER BY rowid').all()) {
      const p: RecordState = JSON.parse(String(row.data))
      this.records.set(p.id, p)
      // Engine creation may have committed before the tracking update.
      if (p.status === 'checking' || p.status === 'tracking' || p.pending === 'confirmed') {
        const item = host.engine.list().find((i) => {
          const d = i.project?.discovery
          return d?.patrolId === p.id && d.digest === p.digest
        })
        if (item) {
          delete p.pending
          this.track(p, item.id, item.project!.discovery!.source, item)
        } else if (p.status === 'checking') this.queue(p)
      }
    }
  }

  private save(p: RecordState) {
    this.host.engine.db
      .prepare('INSERT INTO patrols VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(p.id, JSON.stringify(p))
    this.records.set(p.id, p)
  }

  list() {
    return [...this.records.values()]
      .reverse()
      .map(({ identity, digest, seen, pending, follow, ...p }) => ({
        ...p,
        links: [...p.links],
        active: p.next !== null
      }))
  }

  start(input: unknown): { id: string } {
    const { root, fingerprint, ...options } = request.parse(input)
    if (
      options.history &&
      this.host.engine.dialogue &&
      !this.host.engine.dialogue.enabled('ignorePreferences')
    )
      throw new Conflict('长期记忆已关闭，无法使用 Codex 历史')
    const info = this.host.metadata ? this.host.metadata(root) : this.host.inspect(root)
    if (info.fingerprint !== fingerprint) throw new Conflict('项目已变化，请重新识别')
    for (const p of this.records.values()) {
      if (p.next !== null && p.root === info.root) throw new Conflict('该目录已有活动巡检')
    }
    const id = randomUUID()
    const now = Date.now()
    this.save({
      ...options,
      id,
      root: info.root,
      identity: info.identity,
      branch: info.branch,
      created: now,
      updated: now,
      next: now,
      status: 'queued',
      note: '等待空闲',
      seen: [],
      links: []
    })
    return { id }
  }

  forgetProfile(id: string) {
    const row = this.host.engine.dialogue.knowledge.forget(id)
    if (!row) return
    for (const p of this.records.values()) {
      if (!p.history || p.identity !== row.identity || p.branch !== row.branch) continue
      delete p.learning
      if (p.next !== null) this.stop(p.id)
      else this.save(p)
    }
  }

  stop(id: string): void {
    const p = this.records.get(id)
    if (!p) throw new Conflict('找不到巡检记录')
    if (p.next === null) return
    this.end(p, '已停止巡检，已创建的事项仍由工作台管理')
    if (this.flight?.id === id) this.flight.controller.abort()
  }

  private clearPending(p: RecordState) {
    this.confirmations.get(p.id)?.dispose?.()
    this.confirmations.delete(p.id)
    delete p.pending
  }

  private end(p: RecordState, note: string) {
    this.clearPending(p)
    p.status = 'stopped'
    p.next = null
    p.updated = Date.now()
    p.note = note
    this.save(p)
  }

  private queue(p: RecordState) {
    p.status = 'queued'
    p.note = '等待重新调度'
    p.next = Date.now()
    this.save(p)
  }

  private reading = false
  private async preflight(p: RecordState) {
    this.reading = true
    try {
      const info = await this.host.version!(p.root)
      if (this.closed || p.next === null || this.host.busy(p.root)) return
      if (p.history && !this.host.engine.dialogue.enabled('ignorePreferences')) return
      if (info.root !== p.root || info.identity !== p.identity || info.branch !== p.branch)
        return this.end(p, '目录身份或分支已变化，请重新识别授权')
      this.advance(p, info)
    } catch {
      if (!this.closed && p.next !== null) this.end(p, '无法核验目录或默认测试，巡检已停止，请重新识别')
    } finally {
      this.reading = false
    }
  }
  private inspect(p: RecordState) {
    try {
      const info = this.host.inspect(p.root)
      if (info.root === p.root && info.identity === p.identity && info.branch === p.branch) return info
    } catch {
      this.end(p, '无法核验目录或默认测试，巡检已停止，请重新识别')
      return
    }
    this.end(p, '目录身份或分支已变化，请重新识别授权')
  }

  private remember(p: RecordState) {
    if (p.digest && !p.seen.includes(p.digest)) p.seen.push(p.digest)
  }

  private finish(p: RecordState) {
    this.remember(p)
    p.updated = Date.now()
    p.next = p.repeat ? p.updated + 60_000 : null
    this.save(p)
  }

  private track(p: RecordState, id: string, source: 'suite' | 'audit', item?: Item) {
    p.itemId = id
    p.source = source
    if (!p.links.includes(id)) p.links.push(id)
    p.itemStatus = item?.status
    p.updated = Date.now()
    p.note =
      source === 'audit' ? '默认测试通过，两份原版副本均触发反例断言' : '两份原版副本的默认测试均失败'
    if (item && terminal(item.status)) {
      p.status = item.status === 'passed' ? 'passed' : 'stopped'
      const project = item.project
      if (
        item.status === 'passed' &&
        project?.applied &&
        project.artifact &&
        project.artifact !== p.digest &&
        !p.seen.includes(project.artifact)
      ) {
        if (p.chain && (p.round ?? 1) < chainLimit) {
          this.remember(p)
          p.follow = project.artifact
          p.next = p.updated
          p.note = '已验收写回，准备复查新版本'
          return this.save(p)
        }
        p.seen.push(project.artifact)
        if (p.chain) p.note = '本轮已写回，持续监听后续变更'
      }
      this.finish(p)
    } else {
      p.status = 'tracking'
      this.save(p)
    }
  }

  tick(): void {
    if (this.closed) return
    const engine = this.host.engine
    if (engine.paused || engine.stopped) {
      this.flight?.controller.abort()
      return
    }
    const now = Date.now()
    let items: Item[] | undefined
    const due: RecordState[] = []
    for (const p of this.records.values()) {
      if (p.status === 'tracking') {
        items ??= engine.list()
        const item = items.find((i) => i.id === p.itemId)
        if (item && item.status !== p.itemStatus) this.track(p, item.id, p.source!, item)
      } else if (p.next !== null && p.next <= now && p.status !== 'checking') due.push(p)
    }
    if (
      this.flight &&
      this.records.get(this.flight.id)?.history &&
      engine.dialogue &&
      !engine.dialogue.enabled('ignorePreferences')
    )
      this.flight.controller.abort()
    if (this.flight || this.reading) return
    for (const p of due.sort((a, b) => a.next! - b.next!)) {
      if (p.history && engine.dialogue && !engine.dialogue.enabled('ignorePreferences')) continue
      if (this.host.busy(p.root)) continue
      if (this.host.version) {
        void this.preflight(p)
        break
      }
      const info = this.inspect(p)
      if (info && this.advance(p, info)) break
    }
  }
  private advance(p: RecordState, info: { digest: string }) {
    const now = Date.now()
    if (p.pending) {
      if (info.digest === p.digest) {
        this.complete(p, p.pending)
        return true
      }
      this.remember(p)
      this.clearPending(p)
    }
    const follow = p.follow === info.digest
    if (p.follow && !follow && !p.seen.includes(p.follow)) p.seen.push(p.follow)
    delete p.follow
    if (p.seen.includes(info.digest)) {
      if (p.status === 'queued') {
        p.status = 'unverified'
        p.note = '检查期间项目版本变化，未立项'
        p.updated = now
      }
      p.next = p.repeat ? now + 60_000 : null
      this.save(p)
      return false
    }
    if (follow) p.round = (p.round ?? 1) + 1
    else if (p.digest !== info.digest) p.round = 1
    p.digest = info.digest
    p.status = 'checking'
    p.updated = now
    p.note = '正在检查独立副本'
    delete p.itemId
    delete p.itemStatus
    delete p.source
    this.save(p)
    const controller = new AbortController()
    this.flight = { id: p.id, controller }
    void this.run(p, info.digest, controller.signal)
    return true
  }

  private async run(p: RecordState, digest: string, signal: AbortSignal) {
    try {
      let result: ScanResult
      try {
        result = await this.host.check(
          p.root,
          digest,
          p.audit,
          signal,
          p.chain ? p.round : undefined,
          p.history
            ? (value) => {
                if (this.closed || p.next === null || signal.aborted || p.digest !== digest) return
                if (this.host.engine.dialogue && !this.host.engine.dialogue.enabled('ignorePreferences'))
                  return
                this.host.engine.dialogue?.knowledge.save(p, value)
                p.learning = value
                this.save(p)
              }
            : undefined
        )
      } catch {
        result = { kind: 'blocked', note: '' }
      }
      if ((this.closed || p.next === null || signal.aborted) && result.kind === 'confirmed')
        result.dispose?.()
      if (this.closed || p.next === null) return
      if (signal.aborted) return this.queue(p)
      // Checkpoint completed work before waiting or calling the engine. Only an
      // interrupted check should go through host.check again for this digest.
      this.remember(p)
      p.pending = result.kind
      if (result.kind === 'confirmed') {
        this.confirmations.set(p.id, {
          submit: result.submit,
          source: result.source,
          dispose: result.dispose
        })
      }
      p.status = 'queued'
      p.note = '检查完成，等待空闲后核对项目版本'
      p.next = p.updated = Date.now()
      this.save(p)
      if (
        this.host.version ||
        this.host.engine.paused ||
        this.host.engine.stopped ||
        this.host.busy(p.root)
      )
        return
      const info = this.inspect(p)
      if (!info) return
      if (info.digest !== digest) {
        this.clearPending(p)
        return this.queue(p)
      }
      this.complete(p, result.kind)
    } finally {
      this.flight = undefined
    }
  }

  private complete(p: RecordState, kind: ScanResult['kind']) {
    const confirmation = this.confirmations.get(p.id)
    this.confirmations.delete(p.id)
    delete p.pending
    if (kind === 'confirmed') {
      if (!confirmation) {
        p.status = 'blocked'
        p.note = '服务重启，已确认的问题未能立项。如需重新检查此版本，请重新授权'
        return this.finish(p)
      }
      let id: string
      try {
        id = confirmation.submit(p.id, p.apply)
      } catch {
        p.status = 'blocked'
        p.note = '立项异常，请核对项目后重新授权'
        return this.finish(p)
      }
      return this.track(p, id, confirmation.source)
    }
    p.status = kind
    p.note =
      p.history && p.learning?.messages === 0 && kind === 'unverified'
        ? '未找到这个项目可用的 Codex 历史，未自动立项'
        : {
            blocked: '检查异常，无法确认结果',
            unverified: '候选问题未稳定复现，未立项',
            clean: p.audit ? '默认测试通过，未发现值得自动立项的高影响问题' : '默认测试通过'
          }[kind]
    this.finish(p)
  }

  close(): void {
    this.closed = true
    for (const c of this.confirmations.values()) c.dispose?.()
    this.confirmations.clear()
    this.flight?.controller.abort()
  }
}
