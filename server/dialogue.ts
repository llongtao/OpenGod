import { initializeAtlas, manualLinks, rankMemory, relations, normalize } from './recall.ts'
import {plainRanking} from './public-web.ts'
import {lookup,profileQuestion} from './intent.ts'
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
  investigation?: boolean
  lookup?: import('./intent.ts').Lookup
  pulse?:import('./attention.ts').Pulse
  notice?:boolean
  focusId?:string
  focusAction?:string
  flow?:boolean
  received?:number
  parts?:string[]
  batch?:string[]
  waiting?:string
  sorting?:string
  separate?:boolean
  folded?:string
  automaticTools?: boolean
  needs?: 'read'|'write'|'file'
  amended?: boolean
  sourceUrl?: string
  inspection?: {root:string;identity:string;digest:string;branch:string}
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
  muted?: number
  version?: number
}
export type Context = {
  hypotheses?:string[]
  understand?: Understanding
  signals?: string[]
  preferences: string[]
  previous: { question: string; status: string; choice?: string; answer?: string; pending?: string }[]
}
// Include different topics and sources even if the question repeats none of their words.
function profileNotes(notes: Preference[]) {
  const groups = new Map<string,Preference[]>()
  for(const p of notes){
    const key=p.importedFrom??p.topic??'manual'
    if(!groups.has(key))groups.set(key,[])
    groups.get(key)!.push(p)
  }
  const selected=new Set<Preference>()
  for(let depth=0;selected.size<Math.min(12,notes.length);depth++){
    for(const group of groups.values())if(group[depth]&&selected.size<12)selected.add(group[depth])
  }
  return notes.filter(p=>selected.has(p)).map(p=>({p,reason:'个人回顾 · 不同主题'}))
}
const message = z
  .strictObject({
    request: z.uuid(),
    thread: z.uuid().optional(),
    room: z.uuid().optional(),
    stream:z.boolean().optional(),
    mode: z.enum(['talk', 'task', 'auto', 'inspect']),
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
  z.strictObject({action:z.literal('mute'),id:z.uuid(),on:z.boolean()}),
  z.strictObject({action:z.literal('link'),id:z.uuid(),other:z.uuid(),on:z.boolean()}),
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
    initializeAtlas(db)
  }
  enabled(key: string) {
    return !this.db.prepare('SELECT 1 FROM settings WHERE key=?').get(key)
  }
  memory(all=false) {
    const pinned = this.db
      .prepare('SELECT p.id,p.text,m.at AS updated,m.muted,m.version FROM conversation_preferences p JOIN memory_meta m USING(id) ORDER BY p.rowid DESC')
      .all() as Preference[]
    const learned = this.db
      .prepare(
        'SELECT learned.*,memory_evidence.quote,m.muted,m.version FROM learned JOIN memory_meta m USING(id) LEFT JOIN memory_evidence USING(id) ORDER BY updated DESC'
      )
      .all() as Preference[]
    for (const p of learned) {
      if (p.topic?.startsWith('import:')) p.importedFrom = p.topic.split(':')[1]
    }
    return {
      enabled: this.enabled('ignorePreferences'),
      initiative: this.enabled('ignoreInitiative'),
      preferences: [...pinned, ...learned].filter(p=>all||!p.muted)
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
    const { preferences } = this.memory(true)
    const old = preferences.find((p) => p.id === change.id)
    if(change.action==='mute'){
      if(!old)return '记忆已变化'
      this.db.prepare('UPDATE memory_meta SET muted=? WHERE id=?').run(Number(change.on),old.id)
      if(change.on)this.omit(old.source)
      return
    }
    if(change.action==='link'){
      const other=preferences.find(p=>p.id===change.other)
      if(!old||!other||old.id===other.id||old.origin!==other.origin)return '只能关联相同范围内的不同记忆'
      this.db.prepare(change.on?'INSERT OR IGNORE INTO memory_edges VALUES(?,?)':'DELETE FROM memory_edges WHERE a=? AND b=?').run(...[old.id,other.id].sort())
      return
    }
    if (change.action === 'forget') {
      this.omit(old?.source)
      this.db.prepare('DELETE FROM memory_evidence WHERE id=?').run(change.id)
      this.db.prepare('DELETE FROM learned WHERE id=?').run(change.id)
      this.db.prepare('DELETE FROM conversation_preferences WHERE id=?').run(change.id)
    } else {
      if (preferences.some((p) => normalize(p.text) === normalize(change.text) && p.id !== change.id)) return '已记住相同内容'
      if (old?.topic) {
        this.omit(old.source)
        this.db.prepare('DELETE FROM memory_evidence WHERE id=?').run(change.id)
        this.db
          .prepare('UPDATE learned SET text=?, changes=changes+1, updated=? WHERE id=?')
          .run(change.text, Date.now(), change.id)
        return
      }
      this.db
        .prepare(
          'INSERT INTO conversation_preferences VALUES(?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text'
        )
        .run(change.id, change.text)
    }
  }
  // Quick status answers stay local even when every agent is busy.
  status(i: Item) {
    if (i.thread?.mode !== 'talk' || i.thread.investigation) return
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
  submit(engine: Engine, input: unknown, automatic: boolean, inspection?: Thread['inspection']) {
    const { request, thread, room, stream, mode, spec, collaborate } = message.parse(input)
    if(inspection && mode!=='inspect')return
    if(room&&thread||stream&&mode!=='auto')return
    if (mode === 'inspect' && (collaborate || thread)) return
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
    const suggested=mode==='auto'?lookup(spec.goal):undefined
    // The model distinguishes one-off requests from open-ended follow-ups, including public topics.
    const web=!stream||suggested?.kind==='page'||plainRanking(spec.goal)?suggested:undefined
    const kind = suggested ? 'talk' : mode === 'inspect' ? 'talk' : mode === 'auto' ? (background(spec.goal) ? 'task' : 'talk') : mode
    const item = engine.create(spec, key, origin, undefined, undefined, undefined, {
      id: room??timeline,
      ...(stream&&mode==='auto'?{flow:true}:{}),
      mode: kind,
      ...(mode==='auto'?{automaticTools:true}:{}),
      ...(web?{lookup:web}:{}),
      ...(mode === 'inspect' ? { investigation: true, noInitiative: true, inspection } : {})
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
  private recordRecall(item: string, ranked: { p: Preference; reason: string }[]) {
    if (!ranked.length) return
    const at = Date.now()
    const log = this.db.prepare('INSERT OR IGNORE INTO recall_log VALUES(?,?,?,?,?)')
    for (const {p,reason} of ranked) log.run(item, p.id, p.version ?? 0, at, reason)
  }
  context(i: Item, dispatch = false): Context | undefined {
    if (!i.thread || i.project || i.spec.source) return
    const memory = this.memory()
    if (i.thread.investigation || i.thread.lookup) return { previous: [], preferences: [] }
    if (i.thread.observation) {
      const notes = memory.enabled && !i.thread.noLearning
        ? memory.preferences.filter(p => p.origin === i.origin && !p.importedFrom) : []
      const ranked = rankMemory(i.thread.observation.join(' '), notes, relations(notes, manualLinks(this.db)))
      const understand = this.mind.inputs(i, dispatch, ranked.map(r => r.p))
      if (dispatch && understand) this.recordRecall(i.id, ranked)
      return { previous: [], preferences: [], understand }
    }
    // A reply can paraphrase a borrowed fact. Do not replay it after revocation
    // or in unsolicited drafts, even via the eight-turn conversation window.
    const allowImports =
      memory.enabled && !i.thread.noLearning && !i.thread.proactive && !isPrivate(i.spec.goal)
    const rows = this.db
      .prepare(
        `SELECT data FROM items WHERE json_extract(data,'$.thread.id') IS NOT NULL
     AND json_extract(data,'$.thread.observation') IS NULL
     AND json_extract(data,'$.thread.id')=? AND json_extract(data,'$.thread.folded') IS NULL
     AND json_extract(data,'$.origin')=? AND rowid<(SELECT rowid FROM items WHERE id=?)
     AND NOT EXISTS(SELECT 1 FROM omitted_turns WHERE item=items.id)
     AND NOT EXISTS(SELECT 1 FROM recall_log l LEFT JOIN memory_meta m USING(id)
                    WHERE l.item=items.id AND (?=0 OR m.id IS NULL OR m.muted=1 OR l.version!=m.version))
     AND NOT EXISTS(SELECT 1 FROM import_usage u LEFT JOIN learned f ON u.fact=f.id
                    WHERE u.item=items.id AND (?=0 OR f.id IS NULL OR f.changes!=u.revision))
     ORDER BY rowid DESC LIMIT 8`
      )
      .all(i.thread.id,i.origin, i.id, Number(allowImports),Number(allowImports))
    const previous: Context['previous'] = []
    let budget = 10000
    for (const row of rows) {
      const old: Item = JSON.parse(String(row.data))
      if (old.thread?.investigation||old.thread?.notice) continue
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
    const basis=i.thread.basis
    const eligible=memory.enabled&&!i.thread.noLearning ? memory.preferences.filter(p=>
      basis ? basis.facts.some(b=>b.id===p.id) && p.origin===i.origin :
        !p.origin || (p.origin===i.origin && (!p.importedFrom||allowImports))
    ) : []
    const links=manualLinks(this.db)
    const ranked=basis ? eligible.map(p=>({p,reason:'主动准备依据'})) :
      profileQuestion(i.spec.goal) ? profileNotes(eligible) :
      rankMemory(i.spec.goal,eligible,relations(eligible,links))
    const chosen=ranked.map(r=>r.p)
    const understand=this.mind.inputs(i,dispatch,chosen)
    if(dispatch) this.recordRecall(i.id, ranked)
    const preferences=chosen.filter(p=>!understand||!p.origin).map(p=>p.text)
    return {
      previous: basis && !i.thread.reflection ? [] : previous,
      preferences,
      ...(understand ? { understand } : {}),
      ...(basis ? { signals: basis.signals } : {})
    }
  }
}
