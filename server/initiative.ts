import { randomUUID } from 'node:crypto'
import type { CarePort, Reading, Savings } from './care-host.ts'

const interval = 15 * 60_000
type Episode = {
  id: string
  startedAt: number
  before: Reading
  result?: Savings
  after?: Reading
  verifiedAt?: number
  recoveredAt?: number
  itemId?: string
  status: string
}
type Memory = {
  enabled: boolean
  nextCheckAt: number | null
  last?: Reading
  checkedAt?: number
  error?: string
  history: Episode[]
}

function count(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error('无效计数')
  return n
}

function reading({ free, total }: Reading) {
  if (!total || free > total) throw Error('无效容量')
  return { free: count(free), total: count(total) }
}

export class Initiative {
  private port: CarePort
  private data: Memory
  private running?: AbortController
  private closed = false
  private retryDisableAt?: number
  private phase = ''

  constructor(port: CarePort) {
    this.port = port
    port.db.exec('CREATE TABLE IF NOT EXISTS initiative (id INTEGER PRIMARY KEY, snapshot TEXT NOT NULL)')
    const row = port.db.prepare('SELECT snapshot FROM initiative WHERE id = 1').get()
    this.data = row ? JSON.parse(String(row.snapshot)) : { enabled: false, nextCheckAt: null, history: [] }
  }

  private save() {
    this.port.db.prepare('INSERT OR REPLACE INTO initiative VALUES (1, ?)').run(JSON.stringify(this.data))
  }

  private active(): Episode | undefined {
    const latest = this.data.history[0]
    return latest?.recoveredAt == null ? latest : undefined
  }

  state() {
    const data = this.data
    const status = !data.enabled ? data.error || '未启用' : this.closed || this.port.paused() ? '已暂停'
      : this.phase || data.error || this.active()?.status ||
        (data.last ? data.history.length ? '空间已恢复' : '空间正常' : '等待检查')
    return { ...structuredClone(data), pressure: !!this.active(), status }
  }

  enable(on: boolean) {
    if (this.closed || (this.data.enabled === on && this.retryDisableAt == null)) return
    this.data.enabled = on
    this.data.nextCheckAt = on ? Date.now() : null
    this.data.error = undefined
    if (!on) this.running?.abort()
    try {
      this.save()
      this.retryDisableAt = undefined
    } catch {
      this.data.enabled = false
      this.data.nextCheckAt = null
      if (!on || this.retryDisableAt != null) {
        this.retryDisableAt = Date.now() + 5000
        this.data.error = '本次已停用，设置未保存，将重试保存，重启后可能重新启用'
      } else {
        this.data.error = '未启用，无法保存设置，请稍后再试'
      }
      return
    }
    if (on) this.tick()
  }

  tick(): void {
    if (this.retryDisableAt != null && Date.now() >= this.retryDisableAt) this.enable(false)
    if (this.closed || this.running || !this.data.enabled || this.port.paused() ||
        Date.now() < (this.data.nextCheckAt ?? 0)) return
    const controller = new AbortController()
    this.running = controller
    void this.check(controller.signal).catch(() => {
      if (!controller.signal.aborted) this.data.error = '无法保存照看记录'
    }).finally(() => {
      this.running = undefined
      this.phase = ''
      if (controller.signal.aborted) this.tick()
    })
  }

  private async check(signal: AbortSignal) {
    const data = this.data
    const blocked = () => signal.aborted || !data.enabled || this.port.paused()
    data.nextCheckAt = Date.now() + interval
    data.error = undefined
    this.phase = '正在检查空间'
    this.save()
    let current: Reading
    try {
      current = reading(await this.port.sample())
    } catch {
      if (signal.aborted) return
      data.error = '无法读取空间，请检查设备适配器'
      return this.save()
    }
    if (blocked()) return
    data.last = current
    data.checkedAt = Date.now()
    let episode = this.active()
    if (!episode && current.free / current.total < 0.10) {
      episode = {
        id: randomUUID(), startedAt: data.checkedAt, before: current,
        status: '整理中断，后续仅检查空间'
      }
      data.history.unshift(episode)
      data.history.length = Math.min(data.history.length, 20)
      // Record the attempt before touching disk. A restart cannot safely replay it.
      this.phase = '正在优化重复缓存'
      this.save()
      try {
        const { files, bytes, skipped } = await this.port.compact(signal)
        if (signal.aborted) return
        episode.result = { files: count(files), bytes: count(bytes), skipped: count(skipped) }
      } catch {
        if (signal.aborted) return
        episode.status = '缓存优化失败，后续仅检查空间'
        return this.save()
      }
      episode.status = '等待复查空间'
      this.save()
      if (blocked()) return
      this.phase = '正在复查空间'
      try {
        current = reading(await this.port.sample())
      } catch {
        if (signal.aborted) return
        data.error = '复查失败，下次检查时继续'
        return this.save()
      }
      if (blocked()) return
      data.last = current
      data.checkedAt = Date.now()
    }

    if (episode) {
      if (current.free / current.total >= 0.12) episode.recoveredAt = data.checkedAt
      // The next scheduled reading also completes an interrupted verification.
      if (episode.result && !episode.after) {
        episode.after = current
        episode.verifiedAt = data.checkedAt
        episode.status = '复盘未确认，不再重复提交'
        this.save()
        try {
          const id = this.port.review(episode.id, { ...episode.before }, { ...current }, { ...episode.result })
          if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error('无效事项')
          episode.itemId = id
          episode.status = '已提交复盘'
        } catch {
          data.error = episode.status
        }
      }
    }
    this.save()
  }

  close(): void {
    if (this.retryDisableAt != null) this.enable(false)
    this.closed = true
    this.running?.abort()
  }
}
