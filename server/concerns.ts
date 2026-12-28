import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Conflict } from './engine.ts'

const create = z
  .strictObject({
    autoDraft: z.boolean().optional(),
    title: z.string().trim().min(1).max(160),
    kind: z.enum(['promise', 'follow', 'routine']),
    cadence: z.enum(['once', 'daily', 'weekly']),
    due: z.number().int().min(1).max(4102444800000)
  })
  .refine((c) => !c.autoDraft || c.cadence === 'once')
const update = z.strictObject({
  id: z.uuid(),
  rev: z.number().int(),
  action: z.enum(['later', 'done', 'forget'])
})
export type Concern = z.infer<typeof create> & {
  id: string
  rev: number
  planned: number
  done?: number
  count: number
  notified?: boolean
  conversationItem?: string
  draftId?: string
  draftFailed?: boolean
}

// Use local calendar days. A postponed occurrence does not move the regular time.
export function nextTime(planned: number, now: number, cadence: 'daily' | 'weekly') {
  const t = new Date(planned)
  do {
    t.setDate(t.getDate() + (cadence === 'daily' ? 1 : 7))
  } while (t.getTime() <= now)
  return t.getTime()
}

export class Concerns {
  private db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec('CREATE TABLE IF NOT EXISTS concerns (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  }
  list() {
    return this.db
      .prepare('SELECT data FROM concerns')
      .all()
      .map((r) => JSON.parse(String(r.data)) as Concern)
      .sort((a, b) => a.due - b.due)
  }
  private save(item: Concern) {
    this.db.prepare('INSERT OR REPLACE INTO concerns VALUES (?, ?)').run(item.id, JSON.stringify(item))
  }
  add(input: unknown) {
    const spec = create.parse(input)
    const item = { ...spec, id: randomUUID(), rev: 1, count: 0, planned: spec.due }
    this.save(item)
    return { id: item.id }
  }
  revisit(itemId: string, title: string, days: 1 | 7, now = Date.now()) {
    const prior = this.list().find(c => c.conversationItem === itemId && !c.done)
    if (prior) return { id: prior.id }
    const date = new Date(now)
    date.setDate(date.getDate() + days)
    date.setHours(19, 0, 0, 0)
    const spec = create.parse({title, kind: 'follow', cadence: 'once', due: date.getTime()})
    const item = { ...spec, id: randomUUID(), conversationItem: itemId, rev: 1, count: 0, planned: spec.due }
    this.save(item)
    return { id: item.id }
  }
  act(input: unknown, now = Date.now()) {
    const { id, rev, action } = update.parse(input)
    const item = this.list().find((c) => c.id === id)
    if (!item || item.rev !== rev) throw new Conflict('这件事已经更新，请重新查看')
    if (action === 'forget') {
      this.db.prepare('DELETE FROM concerns WHERE id=?').run(id)
      return
    }
    if (item.done) throw new Conflict('已经办妥')
    if (action === 'later') {
      if (item.due > now) throw new Conflict('尚未到跟进时间')
      item.due = now + 3600000
    } else {
      item.count++
      if (item.cadence === 'once') item.done = now
      else item.due = item.planned = nextTime(item.planned, now, item.cadence)
    }
    item.rev++
    delete item.notified
    this.save(item)
  }
  prepare(now: number, createDraft: (item: Concern) => string) {
    const item = this.list().find(
      (c) =>
        c.autoDraft === true &&
        c.cadence === 'once' &&
        !c.done &&
        !c.draftId &&
        !c.draftFailed &&
        c.due <= now + 1800000
    )
    if (!item) return
    // A restart between creation and saving the link is safe. Engine.create uses the concern ID.
    try {
      item.draftId = createDraft(item)
    } catch {
      item.draftFailed = true
    }
    this.save(item)
  }
  tick(now: number, notify: () => void) {
    const hour = new Date(now).getHours()
    if (hour < 8 || hour >= 22) return
    const due = this.list().filter((c) => !c.done && !c.notified && c.due <= now)
    if (!due.length) return
    for (const item of due) this.save({ ...item, notified: true })
    notify()
  }
}
