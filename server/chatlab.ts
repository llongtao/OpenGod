// ChatLab session schema v10 and interchange v0.0.2. No native client database access.
import { DatabaseSync } from 'node:sqlite'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { hash } from './domain.ts'
import type { Batch } from './chat-read.ts'
import type { ChatMessage } from './chat-perception.ts'

type Data = Record<string, unknown>
function str(v: unknown) {
  return typeof v === 'string' ? v.trim() : ''
}
function sqlite(path: string, now: number) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const tables = db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema='main' AND type='table' AND name IN ('meta','member','message')"
      )
      .all()
    if (tables.length !== 3) throw Error()
    const meta = db
      .prepare(
        'SELECT platform,type,owner_id AS ownerId,group_id AS groupId,schema_version AS version FROM meta LIMIT 1'
      )
      .get()
    if (!meta || meta.version !== 10) throw Error()
    const members = db.prepare('SELECT platform_id AS platformId FROM member LIMIT 4').all()
    const messages = db
      .prepare(
        'SELECT member.platform_id AS sender,m.ts AS timestamp,m.type,m.content,m.platform_message_id AS platformMessageId,m.reply_to_message_id AS replyToMessageId FROM message m JOIN member ON member.id=m.sender_id WHERE m.type=0 AND m.ts BETWEEN ? AND ? AND length(m.content)<=2400 ORDER BY m.ts DESC,m.id DESC LIMIT 301'
      )
      .all(Math.ceil(now / 1000 - 604800), Math.floor(now / 1000))
    return { meta, members, messages }
  } finally {
    db.close()
  }
}
function interchange(path: string) {
  const s = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  if (path.toLowerCase().endsWith('.json')) return JSON.parse(s)
  const lines = s.split(/\r?\n/).filter((l) => l.trim())
  if (!lines.length || lines.length > 40000) throw Error()
  const header = JSON.parse(lines[0])
  if (header._type !== 'header') throw Error()
  const members: Data[] = [],
    messages: Data[] = []
  for (const line of lines.slice(1)) {
    const row = JSON.parse(line)
    if (row._type === 'member') members.push(row)
    if (row._type === 'message') messages.push(row)
  }
  return { meta: header.meta, members, messages }
}
function parse(data: { meta: Data; members: Data[]; messages: Data[] }, now: number) {
  const { meta, members, messages } = data
  const owner = str(meta.ownerId),
    direct = meta.type === 'private'
  if (
    !owner ||
    !/^(wechat|weixin|微信)$/i.test(str(meta.platform)) ||
    (!direct && meta.type !== 'group') ||
    !Array.isArray(messages)
  )
    throw Error()
  const participants = new Set(members.map((m) => str(m.platformId)).filter(Boolean))
  const peer = direct ? [...participants].find((id) => id !== owner) : str(meta.groupId)
  if (!peer || (direct && (participants.size !== 2 || !participants.has(owner)))) throw Error()
  const scope = JSON.stringify(['wx:chatlab', owner, meta.type, peer])
  const records: ChatMessage[] = []
  for (const item of messages) {
    if (item.type !== 0 || typeof item.timestamp !== 'number' || !Number.isSafeInteger(item.timestamp))
      continue
    const at = item.timestamp * 1000,
      text = str(item.content),
      sender = str(item.sender)
    if (
      !sender ||
      !text ||
      text.length > 2400 ||
      at > now ||
      at < now - 604800000 ||
      (direct && !participants.has(sender))
    )
      continue
    const id = str(item.platformMessageId) || hash(JSON.stringify([sender, at, text]))
    const topic = str(item.replyToMessageId) || id
    records.push({
      id: hash(scope + ':message:' + id),
      thread: hash(scope + ':thread:' + (direct ? 'dm' : topic)),
      at,
      text,
      sender: sender === owner ? 'me' : 'other',
      direct,
      mentioned: false
    })
  }
  return records
}
export function readChatLab(folder: string, now: number): Batch {
  if (!lstatSync(folder).isDirectory()) throw Error()
  const files = readdirSync(folder, { withFileTypes: true }).filter(
    (f) => f.isFile() && /\.(?:db|sqlite|sqlite3|json|jsonl)$/i.test(f.name)
  )
  const unique = new Map<string, ChatMessage>()
  let failed = 0,
    partial = files.length > 12,
    bytes = 0
  for (const file of files.slice(0, 12)) {
    try {
      const path = join(folder, file.name),
        st = lstatSync(path)
      const db = /\.(db|sqlite|sqlite3)$/i.test(path)
      if (!st.isFile() || st.nlink !== 1 || st.size > (db ? 256 : 8) * 1024 * 1024) throw Error()
      bytes += db ? 0 : st.size
      if (bytes > 24 * 1024 * 1024) throw Error()
      const rows = parse(db ? sqlite(path, now) : interchange(path), now)
      if (rows.length > 300) partial = true
      for (const m of rows.sort((a, b) => b.at - a.at).slice(0, 300)) unique.set(m.id, m)
    } catch {
      failed++
    }
  }
  if (failed && failed === Math.min(12, files.length)) throw Error()
  const messages = [...unique.values()].sort((a, b) => b.at - a.at).slice(0, 300)
  return {
    messages,
    scanned: messages.length,
    partial: partial || !!failed || unique.size > 300,
    empty: files.length === 0
  }
}
