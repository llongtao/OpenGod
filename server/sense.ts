import type { SensePort, Signal, SignalKind, Sync } from './sense-host.ts'

const day = 86400000
type Row = {
  id: string
  kind: SignalKind
  attempted: number | null
  itemId: string | null
  feedback: 'useful' | 'done' | 'less' | 'keep' | 'cancel' | null
}

function classify(f: Signal, now: number) {
  const age = (now - f.at) / day
  const left = f.due == null ? undefined : (f.due - now) / day
  if (left !== undefined && !(left > 0)) return
  const within = (days: number) => left !== undefined && left <= days
  const pick = (rank: number, category: string, reason: string, observe = false) => ({
    rank,
    category,
    reason,
    observe
  })
  switch (f.kind) {
    case 'renewal':
      if(f.source==='桌面通知')return age<=1?pick(0,'续费提醒','通知提示近期续费，具体时间和金额需在原应用核实'):undefined
      if (within(7)) return pick(0, '自动续费', '邮件提示未来 7 天自动续费，需要决定是否继续')
      break
    case 'pledge':
      if (within(7) || (left === undefined && age <= 7))
        return pick(
          0,
          '我的承诺',
          within(7) ? '我已明确承诺，7 天内到期' : '最近 7 天我已明确承诺，尚未闭环'
        )
      break
    case 'grant':
      if (within(30)) return pick(1, '已获赠额度', '已获赠的额度将在 30 天内到期，可评估用途')
      break
    case 'request':
      if (f.source==='安卓通知'||f.source==='桌面通知') {
        if(age<=1)return pick(1,f.source==='桌面通知'?'桌面提醒':'手机提醒','仅根据通知类别准备核实步骤，详情以原应用为准')
        return
      }
      if (age <= 7) return pick(1, '收到请求', '直接发给我或明确提及我的具体需求，尚未承诺')
      break
    case 'invite':
      if(f.source==='安卓通知'||f.source==='桌面通知')return age<=1?pick(1,f.source==='桌面通知'?'桌面邀请':'手机邀请','核实邀请范围与时间，尚未承诺'):undefined
      if (['飞书', '钉钉', '微信', '微信资料库', '微信自动同步','微信后台'].includes(f.source) && age <= 7)
        return pick(1, '合作或访谈', '有明确邀请，先核实时效与范围')
      if (age <= 30 && (left === undefined || within(30)))
        return pick(
          1,
          '访谈邀请',
          age > 7 ? '邀请较早，先核实是否仍有效，尚未承诺' : '收到访谈邀请，尚未承诺参加'
        )
      break
    case 'waiting':
      if (age > 2 && age <= 30) return pick(2, '等待回复', '发出请求已超过两天，仍未收到回复')
      break
    case 'meeting':
      if (within(7)) return pick(3, '近期会议', '未来 7 天有会议，可提前准备要点')
      break
    case 'birthday':
      if (within(30)) return pick(4, '生日', '近期生日，仅观察', true)
      break
    case 'ending':
      if (within(30)) return pick(4, '订阅结束', '仅提示订阅结束，无自动续费信号', true)
  }
}

export class Sense {
  private port: SensePort
  private notify?: () => Promise<void>
  constructor(port: SensePort, notify?: () => Promise<void>) {
    this.notify = notify
    this.port = port
    port.db.exec(`
      CREATE TABLE IF NOT EXISTS sense_notified (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS sense_settings (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL);
      INSERT OR IGNORE INTO sense_settings VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS sense_threads (thread TEXT PRIMARY KEY, id TEXT, at INTEGER, closed INTEGER);
      CREATE TABLE IF NOT EXISTS sense_records (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, attempted INTEGER, itemId TEXT, feedback TEXT
      );
      CREATE INDEX IF NOT EXISTS sense_attempts ON sense_records(attempted);
    `)
  }

  isEnabled() {
    return this.port.db.prepare('SELECT enabled FROM sense_settings WHERE id=1').get()?.enabled === 1
  }

  enable(on: boolean) {
    if (typeof on !== 'boolean') throw Error('开关值无效')
    this.port.db.prepare('UPDATE sense_settings SET enabled=? WHERE id=1').run(Number(on))
  }

  feedback(input: unknown) {
    const { id, action } = (input ?? {}) as { id?: unknown; action?: unknown }
    if (
      typeof id !== 'string' ||
      (action !== 'useful' &&
        action !== 'done' &&
        action !== 'less' &&
        action !== 'keep' &&
        action !== 'cancel' &&
        action !== 'restore')
    )
      throw Error('反馈无效')
    if ((action === 'keep' || action === 'cancel') && !this.state().decisions.some((f) => f.id === id))
      throw Error('此项无需续费取舍')
    const result = this.port.db
      .prepare('UPDATE sense_records SET feedback=? WHERE id=?')
      .run(action === 'restore' ? null : action, id)
    if (!result.changes) throw Error('未找到对应信号')
  }

  state() {
    const { db } = this.port
    const now = this.port.now()
    const enabled = this.isEnabled()
    const paused = this.port.paused()
    let facts: Signal[] = []
    let sources: Sync[] = []
    let unavailable = false
    if (enabled) {
      try {
        const snapshot = this.port.snapshot()
        facts = snapshot.facts
        sources = snapshot.sources
      } catch {
        unavailable = true
      }
    }

    // Resolve replacements before filtering, including expired and irrelevant updates.
    const latest = new Map<string, Signal>()
    for (const f of facts) {
      if (!Number.isFinite(f.at) || f.at > now) continue
      const prev = latest.get(f.thread)
      // WeChat list timestamps only resolve minutes. Within a minute the later
      // first sighting wins (snapshot is in insertion order), unless already closed.
      if (!prev || f.at > prev.at || (f.at === prev.at &&
        (f.kind === 'closed' || (f.source === '微信后台' && prev.kind !== 'closed'))))
        latest.set(f.thread, f)
    }
    const head = db.prepare('SELECT * FROM sense_threads WHERE thread=?')
    const remember = db.prepare('INSERT OR REPLACE INTO sense_threads VALUES (?,?,?,?)')
    const register = db.prepare('INSERT OR IGNORE INTO sense_records(id,kind) VALUES (?,?)')
    const history = db.prepare('SELECT * FROM sense_records').all() as Row[]
    const records = new Map(history.map((r) => [r.id, r]))
    const feedback = history.filter((r) => r.feedback)
    const muted = new Set(feedback.filter((r) => r.feedback === 'less').map((r) => r.kind))
    const preferred = new Set(feedback.filter((r) => r.feedback === 'useful').map((r) => r.kind))
    const seen = new Set<string>()
    let ignored = 0
    let suppressed = facts.length - latest.size
    const items = Array.from(latest.values())
      .flatMap((f) => {
        const old = head.get(f.thread)
        if (old && (Number(old.at) > f.at || (old.at === f.at && old.closed && f.kind !== 'closed'))) {
          suppressed++
          return []
        }
        if (!old || old.at !== f.at || old.id !== f.id || Boolean(old.closed) !== (f.kind === 'closed'))
          remember.run(f.thread, f.id, f.at, Number(f.kind === 'closed'))
        const choice = classify(f, now)
        if (!choice) {
          ignored++
          return []
        }
        if (seen.has(f.id)) {
          suppressed++
          return []
        }
        seen.add(f.id)
        const row = records.get(f.id)
        if (!row) register.run(f.id, f.kind)
        const hidden = row?.feedback === 'done' || row?.feedback === 'keep' || muted.has(f.kind)
        if (hidden) suppressed++
        const status = row?.itemId
          ? '已关联'
          : row?.attempted != null
            ? '准备未确认'
            : choice.observe
              ? '仅观察'
              : '待准备'
        return [
          {
            ...f,
            ...choice,
            hidden,
            status,
            itemId: row?.itemId ?? null,
            feedback: row?.feedback ?? null
          }
        ]
      })
      .sort(
        (a, b) =>
          a.rank - b.rank ||
          (a.rank === 1 ? Number(preferred.has(b.kind)) - Number(preferred.has(a.kind)) : 0) ||
          (a.due ?? Infinity) - (b.due ?? Infinity) ||
          (a.kind === 'waiting' ? a.at - b.at : b.at - a.at) ||
          a.id.localeCompare(b.id)
      )

    const active = items.filter((i) => !i.hidden)
    const useful = feedback.filter((r) => r.feedback === 'useful').length
    const done = feedback.filter((r) => r.feedback === 'done').length
    const reflection = `有用 ${useful} 条，已处理 ${done} 条不再推荐，按“少看这类”暂停 ${muted.size} 类推荐，可恢复。`
    const settled = [...latest.values()].filter((f) => f.kind === 'closed').length
    const quiet = active.filter((i) => i.observe).length
    const unconfirmed = active.filter((i) => i.status === '准备未确认').length
    const review = [
      settled ? '已见回复或结束信号的 ' + settled + ' 个会话不再催办。' : '',
      quiet ? quiet + ' 条仅观察，不占用准备名额。' : '',
      preferred.size ? '有用反馈让同优先级的相关机会优先准备。' : '暂无有用反馈，按紧迫性和日期排序。',
      unconfirmed ? unconfirmed + ' 条未确认派发结果，已避免重复准备。' : ''
    ].join('')
    const linkedItemIds = history.flatMap((r) => (r.itemId ? [r.itemId] : []))
    return {
      enabled,
      paused,
      sources,
      unavailable,
      linkedItemIds,
      items: active,
      feedback,
      ignored,
      suppressed,
      reflection,
      review,
      decisions: active.filter((i) => i.kind === 'renewal')
    }
  }

  tick(): void {
    try {
      if (!this.isEnabled() || this.port.paused()) return
      const { db } = this.port
      // Reserve before dispatch. An uncertain outcome also consumes one slot.
      const reserve = db.prepare(`UPDATE sense_records SET attempted=?
        WHERE id=? AND attempted IS NULL AND feedback IS NOT 'done' AND feedback IS NOT 'keep'
        AND NOT EXISTS (SELECT 1 FROM sense_records WHERE kind=? AND feedback='less')
        AND (SELECT count(*) FROM sense_records WHERE attempted>?) < 3`)
      const current = this.state()
      if (this.notify && current.decisions.length) {
        const record = db.prepare('INSERT OR IGNORE INTO sense_notified(id) VALUES(?)')
        let fresh = false
        for (const item of current.decisions) if (record.run(item.id).changes) fresh = true
        if (fresh) void this.notify().catch(() => {})
      }
      for (const item of current.items) {
        if (item.status !== '待准备' || item.feedback === 'keep') continue
        if (!this.isEnabled() || this.port.paused()) return
        const now = this.port.now()
        if (!reserve.run(now, item.id, item.kind, now - day).changes) continue
        const itemId = this.port.prepare(item.id)
        db.prepare('UPDATE sense_records SET itemId=? WHERE id=?').run(itemId, item.id)
      }
    } catch {
      // Keep the host timer alive without exposing adapter errors or retrying reserved facts.
    }
  }
}
