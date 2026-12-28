import { normalize } from './recall.ts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { reflectionSchema, type Item } from './domain.ts'
import type { Dialogue, Preference, Thread } from './dialogue.ts'
import type { Engine } from './engine.ts'
import { grounded } from './evidence.ts'
import { isPrivate } from './learning.ts'

export const timeline = '00000000-0000-4000-8000-000000000001'
type Binding = { id: string; revision: number }
type Snapshot = { refs: Record<string, Binding>; signals: Record<string, string>; initiative: boolean }
export type Understanding = {
  facts: Record<string, string>
  imported?: Record<string, string>
  signals: Record<string, string>
  initiative: boolean
}
export type Basis = { facts: Binding[]; signals: string[] }
type Draft = { title: string; goal: string; why: string; basis: Basis; revision: boolean }
const binding = (p: Preference) => ({ id: p.id, revision: p.changes ?? 0 })
const safe = (v: string, max: number) =>
  !!v.trim() &&
  v.length <= max &&
  !isPrivate(v) &&
  !/[\u0000-\u001f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/.test(v)
const dict = (items: string[]) => Object.fromEntries(items.map((x, n) => ['s' + (n + 1), x]))

export class Mind {
  db: DatabaseSync
  dialogue: Dialogue
  // Application supplies coarse, local service status only. No notification text or task titles.
  signals: () => string[] = () => []
  constructor(dialogue: Dialogue) {
    this.dialogue = dialogue
    this.db = dialogue.db
    this.db.exec(`
     CREATE TABLE IF NOT EXISTS memory_snapshot(item TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS draft_queue(source TEXT PRIMARY KEY,origin TEXT NOT NULL,draft TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS memory_evidence(id TEXT PRIMARY KEY,quote TEXT NOT NULL);
   `)
  }
  // Check only new local changes. Never poll a model while nothing has changed.
  watch(engine: Engine, automatic: boolean) {
    if (engine.paused || engine.stopped) return
    const origin = automatic ? '手动协作' : '手动交代'
    const memory = this.dialogue.memory()
    if (
      !memory.enabled ||
      !memory.initiative ||
      !memory.preferences.some((p) => p.origin === origin && !p.importedFrom)
    )
      return
    const signals = this.signals()
    const key = 'seenSignals:' + origin
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)
    const seen: string[] = row ? JSON.parse(String(row.value)) : []
    const fresh = signals.filter((s) => !seen.includes(s))
    const mark = () =>
      this.db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, JSON.stringify(signals))
    if (!fresh.length) {
      if (signals.length !== seen.length) mark()
      return
    }
    const last = this.db
      .prepare(
        `SELECT data FROM items WHERE json_extract(data,'$.origin')=?
       AND (json_extract(data,'$.thread.observation') IS NOT NULL OR json_extract(data,'$.thread.proactive')=1)
       ORDER BY rowid DESC LIMIT 1`
      )
      .get(origin)
    if (last) {
      const prev: Item = JSON.parse(String(last.data))
      if (
        !['passed', 'stopped', 'blocked'].includes(prev.status) ||
        engine.now() - prev.created < 86400000
      )
        return
    }
    if (engine.lanes().chat || engine.lanes().work >= 2) return
    const item = engine.create(
      { title: '运行变化与个人偏好', goal: '判断新的运行变化是否值得主动准备文字成果。' },
      'observe:' + randomUUID(),
      origin,
      undefined,
      undefined,
      undefined,
      { id: timeline, mode: 'task', observation: fresh }
    )
    mark()
    return item
  }
  inputs(i: Item, remember = false, selected?:Preference[]): Understanding | undefined {
    if (!i.thread?.observation && (i.thread?.mode !== 'talk' || isPrivate(i.spec.goal))) return
    const memory = this.dialogue.memory()
    if (!memory.enabled || i.thread.noLearning) return
    const facts: Record<string, string> = {},
      imported: Record<string, string> = {},
      refs: Record<string, Binding> = {}
    for (const [n, p] of (selected??memory.preferences)
      .filter((p) => p.origin === i.origin && (!p.importedFrom || i.thread?.mode === 'talk'))
      .slice(0, 12)
      .entries()) {
      const k = 'm' + (n + 1)
      facts[k] = p.text
      refs[k] = binding(p)
      if (p.importedFrom) imported[k] = p.importedFrom
    }
    const initiative = memory.initiative && !i.thread.noInitiative
    const signals = initiative ? dict(i.thread.observation ?? this.signals()) : {}
    if (remember)
      this.db
        .prepare('INSERT OR REPLACE INTO memory_snapshot VALUES(?,?)')
        .run(i.id, JSON.stringify({ refs, signals, initiative }))
    return { facts, signals, initiative, ...(Object.keys(imported).length ? { imported } : {}) }
  }
  // Manual edits and opt-outs invalidate in-flight suggestions, including replies recovered after restart.
  invalidate() {
    this.db.exec('DELETE FROM memory_snapshot; DELETE FROM draft_queue;')
  }
  valid(origin: string, basis: Basis) {
    const memory = this.dialogue.memory()
    if (!memory.enabled || !memory.initiative) return false
    const signals = this.signals()
    return (
      basis.facts.length > 0 &&
      basis.facts.every((b) =>
        memory.preferences.some(
          (p) => !p.importedFrom && p.origin === origin && p.id === b.id && p.changes === b.revision
        )
      ) &&
      basis.signals.every((s) => signals.includes(s))
    )
  }
  accept(i: Item, raw: unknown) {
    const row = this.db.prepare('DELETE FROM memory_snapshot WHERE item=? RETURNING snapshot').get(i.id)
    if (!row || !this.dialogue.enabled('ignorePreferences')) return
    const snapshot: Snapshot = JSON.parse(String(row.snapshot))
    const parsed = reflectionSchema.safeParse(raw)
    if (!parsed.success || parsed.data.changes.length > 4) {
      i.thread!.skipped = true
      return
    }
    // A late retry cannot override an already processed newer user statement.
    if (
      this.db
        .prepare(
          `SELECT 1 FROM items WHERE rowid>(SELECT rowid FROM items WHERE id=?)
       AND json_extract(data,'$.origin')=? AND json_extract(data,'$.thread.mode')='talk'
       AND json_extract(data,'$.status')='passed' AND json_extract(data,'$.runs')>0 LIMIT 1`
        )
        .get(i.id, i.origin)
    )
      return
    const { changes, proposals } = parsed.data
    if (i.thread?.observation && changes.length) return
    if (snapshot.initiative && !i.thread?.observation)
      this.db
        .prepare('INSERT OR REPLACE INTO settings VALUES(?,?)')
        .run('seenSignals:' + i.origin, JSON.stringify(Object.values(snapshot.signals)))
    const refs = new Map(Object.entries(snapshot.refs))
    const used = new Set<string>()
    const db = this.db
    const mem = this.dialogue.memory()
    const existing = mem.preferences.filter((p) => p.origin === i.origin)
    const known = new Set(this.dialogue.memory(true).preferences.filter(p=>!p.origin||p.origin===i.origin).map(p=>normalize(p.text)))
    const at = Date.now()
    for (const [n, c] of changes.entries()) {
      if (!grounded(i.spec.goal, c.quote) || isPrivate(c.quote)) continue
      const target = Object.hasOwn(snapshot.refs, c.target) ? snapshot.refs[c.target] : undefined
      const old = target && existing.find((p) => p.id === target.id && p.changes === target.revision)
      if (c.action === 'add' ? c.target !== '' : !old || used.has(old.id)) continue
      const text = c.text.trim()
      if (c.action !== 'forget' && (!safe(text, 160) || known.has(normalize(text)))) continue
      const id = old?.id ?? randomUUID()
      used.add(id)
      if (old?.source) db.prepare('INSERT OR IGNORE INTO omitted_turns VALUES(?)').run(old.source)
      if (c.action === 'forget') {
        db.prepare('DELETE FROM learned WHERE id=? AND origin=?').run(id, i.origin)
        db.prepare('DELETE FROM memory_evidence WHERE id=?').run(id)
        db.prepare('INSERT OR IGNORE INTO omitted_turns VALUES(?)').run(i.id)
        refs.delete(c.target)
        continue
      }
      const revision = old ? (old.changes ?? 0) + 1 : 0
      if (old)
        db.prepare('UPDATE learned SET text=?,source=?,updated=?,changes=? WHERE id=? AND origin=?').run(
          text,
          i.id,
          at,
          revision,
          id,
          i.origin
        )
      else {
        db.prepare('INSERT INTO learned VALUES(?,?,?,?,?,?,?)').run(
          id,
          i.origin,
          'model-' + id,
          text,
          i.id,
          at,
          revision
        )
      }
      db.prepare('INSERT OR REPLACE INTO memory_evidence VALUES(?,?)').run(id, c.quote.trim())
      known.add(normalize(text))
      if (old) refs.set(c.target, { id, revision })
      refs.set('n' + (n + 1), { id, revision })
    }
    if (!snapshot.initiative || proposals.length !== 1 || changes.some((c) => c.action === 'forget'))
      return
    const p = proposals[0]
    if (
      (!i.thread?.observation && !grounded(i.spec.goal, p.quote)) ||
      !safe(p.title, 80) ||
      !safe(p.why, 220) ||
      !safe(p.goal, 600) ||
      p.refs.length > 8
    )
      return
    const facts = new Map<string, Binding>(),
      signals = new Set<string>()
    for (const k of p.refs) {
      const b = refs.get(k)
      if (b) facts.set(b.id, b)
      else if (Object.hasOwn(snapshot.signals, k)) signals.add(snapshot.signals[k])
      else return
    }
    if (
      i.thread?.observation &&
      (p.kind !== 'prepare' || ![...signals].some((s) => grounded(s, p.quote)))
    )
      return
    if (facts.size + signals.size < 2) return
    const basis = { facts: [...facts.values()], signals: [...signals] }
    if (!this.valid(i.origin, basis)) return
    const draft: Draft = {
      title: p.title,
      why: p.why,
      goal: p.goal,
      basis,
      revision: p.kind === 'revise'
    }
    db.prepare('INSERT OR IGNORE INTO draft_queue VALUES(?,?,?)').run(
      i.id,
      i.origin,
      JSON.stringify(draft)
    )
  }
  // Create after the reply transaction commits. A replay after a crash uses the same request key.
  flush(engine: Engine) {
    const row = this.db.prepare('SELECT * FROM draft_queue ORDER BY rowid LIMIT 1').get()
    if (!row) return
    const origin = String(row.origin),
      source = String(row.source),
      p: Draft = JSON.parse(String(row.draft))
    const remove = () => this.db.prepare('DELETE FROM draft_queue WHERE source=?').run(source)
    if (!this.valid(origin, p.basis)) return remove()
    const last = this.db
      .prepare(
        `SELECT data FROM items WHERE json_extract(data,'$.thread.proactive')=1 AND json_extract(data,'$.origin')=? ORDER BY rowid DESC LIMIT 1`
      )
      .get(origin)
    const prev: Item | undefined = last && JSON.parse(String(last.data))
    if (prev && !['passed', 'stopped', 'blocked'].includes(prev.status)) return remove()
    if (p.revision) {
      if (
        !prev ||
        prev.status !== 'passed' ||
        prev.thread?.reflection ||
        engine.now() - prev.updated > 7 * 86400000 ||
        !prev.thread?.basis?.facts.some((f) => p.basis.facts.some((b) => b.id === f.id))
      )
        return remove()
    } else if (prev && engine.now() - prev.created < 86400000) return remove()
    const thread: Thread = {
      id: engine.get(source).thread!.id,
      mode: 'task',
      proactive: true,
      reflection: p.revision,
      basis: p.basis,
      why: p.why
    }
    engine.create(
      {
        title: p.title,
        goal: p.goal + '\n只交付可直接使用的文字草稿，不得代为操作或声称已经执行。',
        criteria: ['草稿对应具体需求，遵守已知限制，不编造事实或执行结果']
      },
      'prepare:' + source,
      origin,
      undefined,
      undefined,
      undefined,
      thread
    )
    remove()
  }
}
