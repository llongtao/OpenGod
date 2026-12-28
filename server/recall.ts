import type { Preference } from './dialogue.ts'
import type { DatabaseSync } from 'node:sqlite'

export type Edge = { a: string; b: string; reason: string }
export type Revision = { id: string; text: string; at: number | null; until: number }
export type Recall = { item: string; id: string; at: number; reason: string }

export function initializeAtlas(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS memory_meta(id TEXT PRIMARY KEY, at INTEGER, muted INTEGER DEFAULT 0, version INTEGER DEFAULT 0);' +
      'CREATE TABLE IF NOT EXISTS memory_versions(id TEXT, text TEXT, at INTEGER, until INTEGER);' +
      'CREATE INDEX IF NOT EXISTS version_owner ON memory_versions(id);' +
      'CREATE TABLE IF NOT EXISTS memory_edges(a TEXT,b TEXT,PRIMARY KEY(a,b));' +
      'CREATE TABLE IF NOT EXISTS recall_log(item TEXT,id TEXT,version INTEGER,at INTEGER,reason TEXT,PRIMARY KEY(item,id));' +
      'CREATE INDEX IF NOT EXISTS recall_fact ON recall_log(id);'
  )
  // Existing manual notes have no known creation date. Never invent one.
  for (const table of ['learned', 'conversation_preferences']) {
    const date = table === 'learned' ? 'updated' : 'NULL'
    db.exec(
      'INSERT OR IGNORE INTO memory_meta(id,at) SELECT id,' +
        date +
        ' FROM ' +
        table +
        ';' +
        'CREATE TRIGGER IF NOT EXISTS atlas_add_' +
        table +
        ' AFTER INSERT ON ' +
        table +
        ' BEGIN ' +
        "INSERT INTO memory_meta(id,at) VALUES(new.id,unixepoch('subsec')*1000); END;" +
        'CREATE TRIGGER IF NOT EXISTS atlas_change_' +
        table +
        ' BEFORE UPDATE OF text ON ' +
        table +
        ' WHEN old.text!=new.text BEGIN ' +
        "INSERT INTO memory_versions SELECT id,old.text,at,unixepoch('subsec')*1000 FROM memory_meta WHERE id=old.id;" +
        "UPDATE memory_meta SET at=unixepoch('subsec')*1000,version=version+1 WHERE id=old.id;" +
        'DELETE FROM memory_edges WHERE a=old.id OR b=old.id; END;' +
        'CREATE TRIGGER IF NOT EXISTS atlas_drop_' +
        table +
        ' AFTER DELETE ON ' +
        table +
        ' BEGIN ' +
        'DELETE FROM memory_meta WHERE id=old.id; DELETE FROM memory_versions WHERE id=old.id;' +
        'DELETE FROM memory_edges WHERE a=old.id OR b=old.id;' +
        'INSERT OR IGNORE INTO omitted_turns SELECT item FROM recall_log WHERE id=old.id;' +
        'DELETE FROM recall_log WHERE id=old.id; END;'
    )
  }
}

export const normalize = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[。.!！,，]+$/gu, '')
const filler = new Set([
  '希望',
  '喜欢',
  '用户',
  '想要',
  '不要',
  '一个',
  '什么',
  '这个',
  '怎么',
  '时候',
  '应该',
  '可以',
  '使用',
  '需要',
  '自己',
  '之前',
  '最近',
  '还是',
  '已经',
  '记住',
  '每次',
  '直接',
  '我们',
  '我的',
  'the',
  'and',
  'for',
  'with',
  'user'
])
// Sparse text vectors. Han bigrams also match unsegmented project names.
function tokens(s: string) {
  const result = new Set<string>()
  for (const word of s
    .toLowerCase()
    .normalize('NFKC')
    .match(/[\p{Script=Han}]+|[a-z][a-z0-9_-]+/gu) ?? []) {
    if (/^[a-z]/.test(word)) result.add(word)
    else for (let n = 1; n < word.length; n++) result.add(word.slice(n - 1, n + 1))
  }
  for (const word of filler) result.delete(word)
  return result
}
export function relations(notes: Preference[], explicit: Edge[] = []) {
  const edges: Edge[] = []
  const inverted = new Map<string, Preference[]>()
  for (const p of notes) {
    const near = new Map<Preference, string[]>()
    for (const term of tokens(p.text)) {
      const prior = inverted.get(term) ?? []
      for (const other of prior) {
        if (other.origin !== p.origin) continue
        const shared = near.get(other) ?? []
        shared.push(term)
        near.set(other, shared)
      }
      inverted.set(term, [p, ...prior.slice(0, 6)])
    }
    for (const [q, words] of [...near].sort((a, b) => b[1].length - a[1].length).slice(0, 2))
      edges.push({ a: p.id, b: q.id, reason: '共同词 · ' + words.slice(0, 3).join(' / ') })
  }
  const pair = (e: Edge) => [e.a, e.b].sort().join('|')
  const pinned = new Set(explicit.map(pair))
  return [...explicit, ...edges.filter((e) => !pinned.has(pair(e)))]
}

export function rankMemory(query: string, notes: Preference[], links: Edge[], limit = 12) {
  const words = tokens(query.slice(0, 2000))
  const vectors = notes.map((p) => tokens(p.text))
  const df = new Map<string, number>()
  for (const v of vectors) for (const w of v) df.set(w, 1 + (df.get(w) ?? 0))
  const weight = (term: string) =>
    Math.pow(1 + Math.log((notes.length + 1) / (1 + (df.get(term) ?? 0))), 2)
  const scored = notes.map((p, index) => {
    let norm = 0,
      overlap = 0
    const hits: string[] = []
    for (const term of vectors[index]) {
      norm += weight(term)
      if (words.has(term)) {
        hits.push(term)
        overlap += weight(term)
      }
    }
    const direct = overlap / Math.sqrt(norm || 1)
    return {
      p,
      direct,
      score: direct + 0.12 / (index + 1),
      reason: hits.length ? '命中 · ' + hits.slice(0, 3).join(' / ') : p.origin ? '近期背景' : '手动偏好'
    }
  })
  const byId = new Map(scored.map((r) => [r.p.id, r]))
  for (const { a, b, reason } of links) {
    const x = byId.get(a),
      y = byId.get(b)
    if (!x || !y) continue
    for (const [from, to] of [
      [x, y],
      [y, x]
    ]) {
      const boost = from.direct * (reason === '手动关联' ? 0.65 : 0.22)
      if (boost > to.score) {
        to.score = boost
        to.reason = reason
      }
    }
  }
  // Stable numbering for corrections. Never pass the whole archive as the context.
  const top = new Set(
    scored
      .filter((r, i) => i < 3 || r.direct || r.score > 0.12 / (i + 1))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  )
  return scored.filter((r) => top.has(r))
}

export function manualLinks(db: DatabaseSync) {
  return db.prepare("SELECT a,b,'手动关联' AS reason FROM memory_edges").all() as Edge[]
}
export function atlas(db: DatabaseSync, notes: Preference[]) {
  const edges = relations(notes, manualLinks(db))
  const revisions = db.prepare('SELECT * FROM memory_versions ORDER BY until DESC').all() as Revision[]
  const recent = db
    .prepare(
      'SELECT item,id,recall_log.at,reason FROM recall_log JOIN memory_meta USING(id,version) WHERE muted=0 ORDER BY recall_log.at DESC LIMIT 360'
    )
    .all() as Recall[]
  return { edges, revisions, recent }
}
