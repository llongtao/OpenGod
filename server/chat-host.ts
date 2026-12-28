import { z } from 'zod'
import type { Engine } from './engine.ts'
import { Conflict } from './engine.ts'
import type { Sense } from './sense.ts'
import type { senseHost } from './sense-host.ts'
import { perceive } from './chat-perception.ts'
import { sources, readChat, Availability, type Source } from './chat-read.ts'

export function chatHost(
  engine: Engine,
  sense: Sense,
  feed: ReturnType<typeof senseHost>,
  read = readChat
) {
  const db = engine.db
  db.exec(
    'CREATE TABLE IF NOT EXISTS chat_sources (source TEXT PRIMARY KEY, enabled INTEGER NOT NULL, status TEXT NOT NULL, last INTEGER, scanned INTEGER NOT NULL, kept INTEGER NOT NULL)'
  )
  for (const src of sources)
    db.prepare("INSERT OR IGNORE INTO chat_sources VALUES(?,0,'已关闭',NULL,0,0)").run(src)
  const flights = new Map<Source, AbortController>()
  const transientHints = new Map<Source, string>()
  const next = new Map<Source, number>()
  const enabled = (source: Source) =>
    db.prepare('SELECT enabled FROM chat_sources WHERE source=?').get(source)?.enabled === 1
  const allowed = () => !engine.stopped && !engine.paused && sense.isEnabled()
  const state = () =>
    sources.map((source) => {
      const r = db.prepare('SELECT * FROM chat_sources WHERE source=?').get(source)!
      return {
        source,
        enabled: !!r.enabled,
        status:
          flights.has(source) && !(source === '微信后台' && r.last != null)
            ? '检查中'
            : r.enabled && !allowed()
              ? '主动发现已关闭或暂停'
              : String(r.status) + (r.enabled ? (transientHints.get(source) ?? '') : ''),
        last: r.last == null ? null : Number(r.last),
        scanned: Number(r.scanned),
        kept: Number(r.kept)
      }
    })
  function abort(src: Source) {
    transientHints.delete(src)
    flights.get(src)?.abort()
    flights.delete(src)
  }
  function close() {
    for (const s of sources) abort(s)
  }
  async function check(source: Source) {
    if (!allowed() || !enabled(source) || flights.has(source)) return
    const c = new AbortController()
    flights.set(source, c)
    try {
      const batch = await read(source, engine.now(), c.signal)
      if (c.signal.aborted || !allowed() || !enabled(source)) return
      transientHints.set(
        source,
        batch.visibleHints?.length ? ' · 可能涉及' + batch.visibleHints.join('、') + '（未立项）' : ''
      )
      const facts = perceive(batch.messages, engine.now()).map((f) => {
        if (source === '微信后台' && f.kind === 'request') {
          const body = batch.messages.find((m) => m.id === f.id)?.text ?? ''
          // Only fixed categories can reach the draft, never verbatim preview text.
          const topic = /排期|档期|日程/.test(body)
            ? '核对排期'
            : /故障|异常|排查/.test(body)
              ? '排查问题'
              : /文档|报告|材料|清单/.test(body)
                ? '核对材料'
                : undefined
          if (topic) return { ...f, source, title: '收到请求 · ' + topic }
        }
        return { ...f, source }
      })
      const kept = facts.filter((f) => f.kind !== 'closed').length
      const status = [
        batch.summary ??
          (batch.empty ? '等待 ChatLab 文件' : batch.partial ? '仅读到部分近期消息' : '检查完成'),
        batch.unknown ? '发送者未确认，跳过 ' + batch.unknown + ' 条' : '',
        facts.length > kept ? '已结束 ' + (facts.length - kept) + ' 条' : ''
      ]
        .filter(Boolean)
        .join(' · ')
      feed.save({ source, syncedAt: engine.now(), scanned: batch.scanned, kept }, facts)
      db.prepare('UPDATE chat_sources SET status=?,last=?,scanned=?,kept=? WHERE source=?').run(
        status,
        engine.now(),
        batch.scanned,
        kept,
        source
      )
    } catch (err) {
      if (c.signal.aborted || engine.stopped) return
      transientHints.delete(source)
      db.prepare('UPDATE chat_sources SET status=?,last=?,scanned=0,kept=0 WHERE source=?').run(
        err instanceof Availability ? err.message : '检查未完成，稍后重试',
        engine.now(),
        source
      )
    } finally {
      if (flights.get(source) === c) {
        flights.delete(source)
        next.set(
          source,
          engine.now() +
            (source === '微信后台'
              ? 5000
              : source === '微信'
                ? 60000
                : source === '微信自动同步'
                  ? 5 * 60000
                  : 15 * 60000)
        )
      }
    }
  }
  function tick() {
    if (!allowed()) {
      close()
      return
    }
    for (const src of sources) if (engine.now() >= (next.get(src) ?? 0) && enabled(src)) void check(src)
  }
  const schema = z.strictObject({ source: z.enum(sources) })
  function enable(input: unknown) {
    const { source, enabled: on } = schema.extend({ enabled: z.boolean() }).parse(input)
    if (on === enabled(source)) return
    abort(source)
    next.delete(source)
    db.prepare(
      'UPDATE chat_sources SET enabled=?,status=?,last=NULL,scanned=0,kept=0 WHERE source=?'
    ).run(Number(on), on ? '等待检查' : '已关闭', source)
    if (!on) feed.clearChat(source)
    if (on) void check(source)
  }
  function manual(input: unknown) {
    const { source } = schema.parse(input)
    if (!enabled(source) || !allowed()) throw new Conflict('请先开启主动发现和对应来源，并恢复调度')
    void check(source)
  }
  return { state, enable, manual, close, tick, check }
}
