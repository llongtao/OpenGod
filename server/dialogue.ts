import { ProjectKnowledge } from './project-history.ts'
import { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { answerOf, specSchema, type Item } from './domain.ts'
import type { Engine } from './engine.ts'
import { Mind, timeline, type Understanding, type Basis } from './mind.ts'
import { background, isPrivate } from './learning.ts'

export type Thread = {
  id: string
  mode: 'talk' | 'task'
  observation?: string[]
  noLearning?: boolean
  noInitiative?: boolean
  proactive?: boolean
  reflection?: boolean
  basis?: Basis
  why?: string
  skipped?: boolean
}
export type Preference = {
  id: string
  text: string
  topic?: string
  source?: string
  quote?: string
  updated?: number
  changes?: number
  origin?: string
  importedFrom?: string
}
export type Context = {
  understand?: Understanding
  signals?: string[]
  preferences: string[]
  previous: { question: string; status: string; choice?: string; answer?: string; pending?: string }[]
}
const message = z
  .strictObject({
    request: z.uuid(),
    thread: z.uuid().optional(),
    mode: z.enum(['talk', 'task', 'auto']),
    spec: specSchema,
    collaborate: z.boolean().default(false)
  })
  .refine(
    (x) =>
      !x.spec.source &&
      !x.spec.cases &&
      (x.mode === 'task' || (!x.spec.choice && !x.spec.criteria.length))
  )
const memoryChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), id: z.uuid(), text: z.string().trim().min(1).max(160) }),
  z.strictObject({ action: z.literal('forget'), id: z.uuid() }),
  z.strictObject({ action: z.literal('use'), on: z.boolean() }),
  z.strictObject({ action: z.literal('initiative'), on: z.boolean() })
])
export class Dialogue {

  knowledge: ProjectKnowledge
  mind: Mind
  db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    this.knowledge = new ProjectKnowledge(db)
    this.mind = new Mind(this)
    db.exec(`CREATE TABLE IF NOT EXISTS conversation_preferences(id TEXT PRIMARY KEY, text TEXT NOT NULL UNIQUE);
    CREATE INDEX IF NOT EXISTS conversation_thread ON items(json_extract(data,'$.thread.id'));
    CREATE TABLE IF NOT EXISTS learned(id TEXT PRIMARY KEY,origin TEXT,topic TEXT,text TEXT,source TEXT,updated INTEGER,changes INTEGER, UNIQUE(origin,topic));
    CREATE TABLE IF NOT EXISTS omitted_turns(item TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS import_usage(item TEXT, fact TEXT, revision INTEGER, PRIMARY KEY(item,fact));`)
  }
  enabled(key: string) {
    return !this.db.prepare('SELECT 1 FROM settings WHERE key=?').get(key)
  }
  memory() {
    const pinned = this.db
      .prepare('SELECT id,text FROM conversation_preferences ORDER BY rowid DESC')
      .all() as Preference[]
    const learned = this.db
      .prepare(
        'SELECT learned.*,memory_evidence.quote FROM learned LEFT JOIN memory_evidence USING(id) ORDER BY updated DESC'
      )
      .all() as Preference[]
    for (const p of learned) {
      if (p.topic?.startsWith('import:')) p.importedFrom = p.topic.split(':')[1]
    }
    return {
      enabled: this.enabled('ignorePreferences'),
      initiative: this.enabled('ignoreInitiative'),
      preferences: [...pinned, ...learned]
    }
  }
  private omit(source?: string) {
    if (source) this.db.prepare('INSERT OR IGNORE INTO omitted_turns VALUES(?)').run(source)
  }
  change(input: unknown) {
    const change = memoryChange.parse(input)
    this.mind.invalidate()
    if (change.action === 'use' || change.action === 'initiative') {
      const name = change.action === 'use' ? 'ignorePreferences' : 'ignoreInitiative'
      this.db
        .prepare(
          change.on ? 'DELETE FROM settings WHERE key=?' : "INSERT OR IGNORE INTO settings VALUES(?,'1')"
        )
        .run(name)
      return
    }
    const { preferences } = this.memory()
    const old = preferences.find((p) => p.id === change.id)
    if (change.action === 'forget') {
      this.omit(old?.source)
      this.db.prepare('DELETE FROM memory_evidence WHERE id=?').run(change.id)
      this.db.prepare('DELETE FROM learned WHERE id=?').run(change.id)
      this.db.prepare('DELETE FROM conversation_preferences WHERE id=?').run(change.id)
    } else {
      if (preferences.some((p) => p.text === change.text && p.id !== change.id)) return '已记住相同内容'
      if (old?.topic) {
        this.omit(old.source)
        this.db.prepare('DELETE FROM memory_evidence WHERE id=?').run(change.id)
        this.db
          .prepare('UPDATE learned SET text=?, changes=changes+1, updated=? WHERE id=?')
          .run(change.text, Date.now(), change.id)
        return
      }
      if (preferences.filter((p) => !p.topic).length >= 12 && !old)
        return '最多保留 12 条手动记忆，请先移除旧记忆'
      this.db
        .prepare(
          'INSERT INTO conversation_preferences VALUES(?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text'
        )
        .run(change.id, change.text)
    }
  }
  // Quick status answers stay local even when every agent is busy.
  status(i: Item) {
    if (i.thread?.mode !== 'talk') return
    const text = i.spec.goal.replace(/[？?。！!\s]/g, '')
    if (
      !/^(?:现在|目前)?(?:你)?(?:在忙什么|在做什么|进度如何|进展如何|进度怎么样|进展怎么样|有几件事在做|后台在做什么)$/.test(
        text
      )
    )
      return
    const rows = this.db
      .prepare(
        `SELECT json_extract(data,'$.status') status,count(*) n FROM items
       WHERE coalesce(json_extract(data,'$.thread.mode'),'task')!='talk'
       GROUP BY status`
      )
      .all()
    const counts = Object.fromEntries(rows.map((r) => [String(r.status), Number(r.n)]))
    const n = (...keys: string[]) => keys.reduce((sum, key) => sum + (counts[key] ?? 0), 0)
    return (
      '现在有 ' +
      n('running', 'checking') +
      ' 件事在执行，' +
      n('queued') +
      ' 件排队，' +
      n('decision') +
      ' 件等你决定，' +
      n('blocked', 'uncertain') +
      ' 件需要处理。'
    )
  }
  submit(engine: Engine, input: unknown, automatic: boolean) {
    const { request, thread, mode, spec, collaborate } = message.parse(input)
    let origin = collaborate && automatic ? '手动协作' : '手动交代'
    // Old tabs may still name an earlier turn. Never use this to widen who sees its history.
    if (thread) {
      const first = this.db
        .prepare('SELECT data FROM items JOIN requests ON items.id=requests.item WHERE requests.key=?')
        .get('talk:' + thread)
      if (!first) return
      const prior: Item = JSON.parse(String(first.data))
      if (prior.origin === '手动协作' && origin === '手动交代') return
      origin = prior.origin
    }
    const key = 'talk:' + request
    const kind = mode === 'auto' ? (background(spec.goal) ? 'task' : 'talk') : mode
    const item = engine.create(spec, key, origin, undefined, undefined, undefined, {
      id: timeline,
      mode: kind
    })
    return item
  }
  shouldStop(i: Item) {
    if (i.thread?.observation) {
      const m = this.memory()
      return (
        !m.enabled ||
        !m.initiative ||
        !m.preferences.some((p) => p.origin === i.origin && !p.importedFrom) ||
        !i.thread.observation.every((s) => this.mind.signals().includes(s))
      )
    }
    if (!i.thread?.proactive) return false
    if (i.thread.basis) return !this.mind.valid(i.origin, i.thread.basis)
    const memory = this.memory()
    return !memory.enabled || !memory.initiative
  }
  context(i: Item, dispatch = false): Context | undefined {
    if (!i.thread || i.project || i.spec.source) return
    const memory = this.memory()
    if (i.thread.observation)
      return { previous: [], preferences: [], understand: this.mind.inputs(i, dispatch) }
    // A reply can paraphrase a borrowed fact. Do not replay it after revocation
    // or in unsolicited drafts, even via the eight-turn conversation window.
    const allowImports =
      memory.enabled && !i.thread.noLearning && !i.thread.proactive && !isPrivate(i.spec.goal)
    const rows = this.db
      .prepare(
        `SELECT data FROM items WHERE json_extract(data,'$.thread.id') IS NOT NULL
     AND json_extract(data,'$.thread.observation') IS NULL
     AND json_extract(data,'$.origin')=? AND rowid<(SELECT rowid FROM items WHERE id=?)
     AND NOT EXISTS(SELECT 1 FROM omitted_turns WHERE item=items.id)
     AND NOT EXISTS(SELECT 1 FROM import_usage u LEFT JOIN learned f ON u.fact=f.id
                    WHERE u.item=items.id AND (?=0 OR f.id IS NULL OR f.changes!=u.revision))
     ORDER BY rowid DESC LIMIT 8`
      )
      .all(i.origin, i.id, Number(allowImports))
    const previous: Context['previous'] = []
    let budget = 10000
    for (const row of rows) {
      const old: Item = JSON.parse(String(row.data))
      if (old.project || old.spec.source || old.status === 'stopped' || isPrivate(old.spec.goal))
        continue
      const entry = {
        question: old.spec.goal.slice(0, 1200),
        status:
          old.status === 'passed'
            ? old.thread?.mode === 'talk'
              ? '已回复'
              : '已验收'
            : old.note.slice(0, 220),
        choice: answerOf(old)?.label,
        pending: old.status === 'decision' ? old.decision?.question : undefined,
        answer: old.status === 'passed' ? old.results.at(-1)?.text.slice(0, 5200) : undefined
      }
      budget -= JSON.stringify(entry).length
      if (budget < 0) break
      previous.unshift(entry)
    }
    const understand = this.mind.inputs(i, dispatch)
    if (dispatch && allowImports) {
      const imports = memory.preferences.filter((p) => p.importedFrom && p.origin === i.origin)
      if (imports.length) {
        this.db
          .prepare(
            `INSERT OR REPLACE INTO import_usage
          SELECT ?, id, changes FROM learned WHERE origin=? AND topic LIKE 'import:%'`
          )
          .run(i.id, i.origin)
      }
    }
    const basis = i.thread.basis
    const preferences =
      memory.enabled && !i.thread.noLearning
        ? memory.preferences
            .filter((p) =>
              basis
                ? basis.facts.some((b) => b.id === p.id)
                : !p.origin ||
                  (!understand && p.origin === i.origin && (!p.importedFrom || allowImports))
            )
            .map((p) => p.text)
        : []
    return {
      previous: basis && !i.thread.reflection ? [] : previous,
      preferences,
      ...(understand ? { understand } : {}),
      ...(basis ? { signals: basis.signals } : {})
    }
  }
}
