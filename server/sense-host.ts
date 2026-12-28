import type { DatabaseSync } from 'node:sqlite'
import type { Engine } from './engine.ts'

// Closed, sanitized facts extracted by a local mail / calendar adapter.
// No original messages, addresses, attendees, links from bodies or access tokens.
export type SignalKind =
  | 'request'
  | 'pledge'
  | 'waiting'
  | 'closed'
  | 'invite'
  | 'renewal'
  | 'grant'
  | 'ending'
  | 'meeting'
  | 'birthday'
  | 'other'
export type Signal = {
  id: string // stable, opaque ID of one fact
  thread: string // same conversation or calendar event
  source: import('./chat-read.ts').Source | '安卓通知' | '桌面通知' | 'Gmail' | 'Google 日历' | '国内邮箱' | '国内日历'
  kind: SignalKind // pledge=explicit sent promise, waiting=outgoing request still awaiting answer, closed=newer closure/reply
  at: number // observed source timestamp in ms
  due?: number // deadline / expiry / start time in ms
  title: string
  detail: string // locally produced summary; display only
}
export type Sync = { source: Signal['source']; syncedAt: number; scanned: number; kept: number }
export type SensePort = {
  db: DatabaseSync
  paused(): boolean
  now(): number
  snapshot(): { facts: Signal[]; sources: Sync[] }
  // Host creates one idempotent private text item per fact ID using only sanitized typed fields.
  // Only applies to pledge, waiting, invite, renewal, grant, meeting. No external actions or mail sending.
  prepare(id: string): string
}

import { z } from 'zod'
import { hash } from './domain.ts'
import { Conflict } from './engine.ts'
const instant = z.number().int().positive().max(864000000000000)
const record = z.strictObject({
  id: z.string().min(1).max(1024),
  thread: z.string().min(1).max(1024).optional(),
  at: instant,
  subject: z.string().max(600),
  text: z.string().max(4000).optional(),
  sent: z.boolean().optional(),
  reply: z.boolean().optional(),
  peer: z.string().min(1).max(320).optional(),
  bulk: z.boolean().optional(),
  start: instant.optional(),
  end: instant.optional(),
  birthday: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  accepted: z.boolean().optional(),
  transparent: z.boolean().optional()
})
type RecordInput = z.infer<typeof record>
const batch = z.strictObject({
  source: z.enum(['Gmail', 'Google 日历', '国内邮箱', '国内日历']),
  records: z.array(record).max(300),
  // Only complete calendar snapshots may be used for proposing times.
  coverage: z.strictObject({ from: instant, to: instant }).optional()
})
const day = 86400000
const shanghai = (n: number) => new Date(n + 8 * 3600000).toISOString().slice(0, 10)
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
function deadline(text: string, at: number) {
  const m = text.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d\d)\b/i
  )
  const c = text.match(
    /(?:(20\d\d)\s*[年./-]\s*|(?=\d{1,2}\s*月))(\d{1,2})\s*[月./-]\s*(\d{1,2})(?:\s*[日号]|\b)/
  )
  if (!m && !c) return
  let year = m ? +m[3] : +(c![1] || shanghai(at).slice(0, 4))
  const month = m ? months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1 : +c![2]
  const date = m ? +m[2] : +c![3]
  // A date without a stated timezone is a day-level reminder, not an exact cutoff.
  if (!m && !c![1] && month === 1 && shanghai(at).slice(5, 7) === '12') year++
  const n = Date.UTC(year, month - 1, date, 15, 59, 59)
  if (shanghai(n) !== [year, ('0' + month).slice(-2), ('0' + date).slice(-2)].join('-')) return
  return n
}
function classify(source: Signal['source'], r: RecordInput): Signal {
  const id = hash(source + ':' + r.id)
  const thread = hash(source + ':' + (r.thread ?? r.id))
  const fact = (kind: SignalKind, title: string, detail: string, due?: number): Signal => ({
    id,
    thread,
    source,
    kind,
    at: r.at,
    title,
    detail,
    due
  })
  const ignore = () => fact('other', '', '')
  if (source.endsWith('日历')) {
    if (r.cancelled) return fact('closed', '已取消', '日历事件已取消或已拒绝')
    if (!r.start) return ignore()
    if (r.birthday || /生日|birthday/i.test(r.subject))
      return fact('birthday', '生日提醒', '仅记录日期，不推断身份或发送祝福。', r.start)
    if (r.accepted) return fact('meeting', '已确认的日程', '已接受或自己组织，按开始时间准备。', r.start)
    return ignore()
  }
  const body = (r.text || '').split(
    /(?:^|\n)\s*(?:>|On .+ wrote:|发件人[：:]|-----Original Message-----)/i
  )[0]
  const text = (r.subject + ' ' + body).replace(/\s+/g, ' ')
  if (
    /验证码|验证代码|sign[ -]?in|verify|login|security|安全提醒|password|一次性密码|verification|登录|重置密码|动态口令/i.test(
      r.subject
    )
  )
    return ignore()
  const product =
    [
      'OpenGame',
      'Open Design',
      'ChatGPT',
      'OpenAI',
      'Google Play',
      '飞书',
      '钉钉',
      '腾讯会议',
      '企业微信',
      '网易云'
    ].find((n) => text.toLowerCase().includes(n.toLowerCase())) || ''
  const date = deadline(r.sent ? body : text, r.at)
  const amount = text.match(/(?:\$|USD\s*)\d{1,4}(?:\.\d{1,2})?(?![\d.])/i)?.[0]
  const when = date ? ' 日期为 ' + shanghai(date) + '，以原通知为准。' : ''
  if (r.sent) {
    if (/我(?:们)?(?:不会|不再|无法)|I (?:cannot|will not)/i.test(body)) return ignore()
    if (
      /(?<!你说|他说|她说|如果)(?:我(?:们)?(?:保证|答应|承诺|会|将)|I(?:'ll| will))[^。.!?]{0,55}(?:回复|提交|发给|提供|交付|确认|send|deliver|reply)/i.test(
        body
      )
    )
      return fact(
        'pledge',
        '已发邮件中的明确承诺',
        '已发邮件明确答应跟进，先核对履行状态。' + when,
        date
      )
    if (/请(?:问|确认|回复)|盼复|烦请|could you|please (?:confirm|reply)/i.test(body))
      return fact('waiting', '等待对方回复', '已发邮件中有明确请求，尚未见同一会话的后续回复。')
    return fact('closed', '已回复', '同一会话出现后续已发邮件，停止旧跟进。')
  }
  if (/case is now closed|工单已关闭|已结案|无需回复|不接受回复|not monitored for replies/i.test(body))
    return fact('closed', '已结案', '后续回复明确已结案，停止催办。')
  if (
    /(?:不再|不会|已取消|已关闭|未开启)(?:自动)?续[费订]|(?:won.t|will not)(?: automatically)? renew|auto.renewal (?:is off|cancelled)/i.test(
      text
    )
  )
    return fact('ending', product + ' 订阅结束提示', '已通知不续订，不视为待扣款。' + when, date)
  if (r.reply && !r.bulk && !/邀请|访谈|interview/i.test(text))
    return fact('closed', '已收到回复', '对方已回复，停止原会话的自动跟进。')
  if (r.bulk && !/will automatically renew|将自动续[费订]/i.test(text)) return ignore()
  if (/(?:automatically renew|续费提醒|自动续订|自动续费|即将扣款)/i.test(text) && date)
    return fact(
      'renewal',
      product + ' 自动续费',
      '通知称将自动续费，请核实当前订阅状态和是否继续。' + when,
      date
    )
  if (
    /(?:credits (?:has|have) been added|额度已到账|赠送额度已发放|credits are ready)/i.test(text) &&
    /expire|到期|失效/i.test(text) &&
    date
  )
    return fact(
      'grant',
      product + ' API 额度到期',
      '邮件提到已获赠' + (amount ? ' ' + amount : '') + ' 额度，余额和适用范围待核实。' + when,
      date
    )
  if (
    /约.{0,12}时间聊聊|抽\s*\d{1,3}\s*分钟分享|体验交流|访谈邀请|用户访谈|邀请您参加|邀请你参加|interview invitation|research interview/i.test(
      text
    ) &&
    /分享|交流|访谈|interview/i.test(body)
  )
    return fact(
      'invite',
      product + ' 交流邀请',
      '收到交流邀请' +
        (/30\s*(?:分钟|min)/i.test(text) ? '，约 30 分钟' : '') +
        (amount && /credits|额度/i.test(text) ? '，提及 ' + amount + ' 额度' : '') +
        '。尚未承诺，须先核实是否仍有效。'
    )
  if (r.reply || /已收到.{0,10}申请|received your request/i.test(text))
    return fact('closed', '已收到回复', '对方已回复，不再自动催促。')
  return ignore()
}

function suggestions(now: number, range: { from: number; to: number }, records: RecordInput[]) {
  const windows: string[] = []
  for (let j = 1; j <= 10 && windows.length < 2; j++) {
    const date = shanghai(now + j * day)
    const start = Date.parse(date + 'T15:00:00+08:00'),
      end = start + 1800000
    const weekday = new Date(start).getUTCDay()
    if ([0, 6].includes(weekday) || start < range.from || end > range.to) continue
    if (
      records.some(
        (r) => !r.cancelled && !r.transparent && r.start && r.start < end && (!r.end || r.end > start)
      )
    )
      continue
    windows.push(date + ' 15:00–15:30')
  }
  return windows
}

export function senseHost(engine: Engine) {
  const db = engine.db
  db.exec(
    'CREATE TABLE IF NOT EXISTS sensed(id TEXT PRIMARY KEY, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sense_sync(source TEXT PRIMARY KEY, data TEXT NOT NULL)'
  )
  let cache: { facts: Signal[]; sources: Sync[] } | undefined
  function snapshot() {
    if (!cache) {
      const facts = db
        .prepare('SELECT data FROM sensed ORDER BY rowid')
        .all()
        .map((r) => JSON.parse(String(r.data)) as Signal)
      const sources = db
        .prepare('SELECT data FROM sense_sync')
        .all()
        .map((r) => {
          const { windows, ...sync } = JSON.parse(String(r.data))
          return sync as Sync
        })
      cache = { facts, sources }
    }
    return structuredClone(cache)
  }
  function sync(input: unknown) {
    const { source, records, coverage } = batch.parse(input)
    const now = engine.now()
    if (coverage && (!source.endsWith('日历') || coverage.to <= coverage.from))
      throw new Conflict('日历覆盖区间无效')
    if (
      records.some((r) =>
        source.endsWith('日历')
          ? !r.cancelled && (!r.start || (r.end && r.end <= r.start))
          : r.start || r.end
      )
    )
      throw new Conflict('记录与来源不匹配')
    // Only compare participant keys inside this batch. Never persist addresses or a contact graph.
    const facts = records
      .map((r) => {
        const f = classify(source, r)
        if (r.peer && !r.bulk && ['waiting', 'invite', 'pledge'].includes(f.kind)) {
          const prior = records.filter(
            (x) =>
              x.peer === r.peer &&
              !x.bulk &&
              x.at < r.at &&
              x.at >= r.at - 90 * day &&
              (x.thread ?? x.id) !== (r.thread ?? r.id)
          )
          if (prior.some((x) => x.sent) && prior.some((x) => !x.sent)) {
            f.detail += '近 90 天在其他会话也有双向邮件往来，不推断亲密程度。'
          }
        }
        return f
      })
      .filter((f) => f.kind !== 'other')
    const stats: Sync = { source, syncedAt: now, scanned: records.length, kept: facts.length }
    return save(stats, facts, coverage, records)
  }
  function clearChat(source: import('./chat-read.ts').Source | '安卓通知' | '桌面通知') {
    engine.tx(() => {
      db.prepare("DELETE FROM sensed WHERE json_extract(data,'$.source')=?").run(source)
      db.prepare('DELETE FROM sense_sync WHERE source=?').run(source)
    })
    cache = undefined
  }
  function save(
    stats: Sync,
    facts: Signal[],
    coverage?: { from: number; to: number },
    records: RecordInput[] = []
  ) {
    const { source, syncedAt: now } = stats
    const windows = coverage ? suggestions(now, coverage, records) : []
    engine.tx(() => {
      if (coverage) {
        // A complete primary calendar window replaces cancelled or removed events.
        db.prepare(
          "DELETE FROM sensed WHERE json_extract(data,'$.source')=? AND json_extract(data,'$.due') >= ? AND json_extract(data,'$.due') < ?"
        ).run(source, coverage.from, coverage.to)
      }
      const put = db.prepare(
        "INSERT INTO sensed(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE json_extract(sensed.data,'$.at') <= json_extract(excluded.data,'$.at')"
      )
      for (const f of facts) put.run(f.id, JSON.stringify(f))
      db.prepare('INSERT OR REPLACE INTO sense_sync VALUES(?,?)').run(
        source,
        JSON.stringify({ ...stats, windows })
      )
      db.prepare(
        "DELETE FROM sensed WHERE COALESCE(json_extract(data,'$.due'),json_extract(data,'$.at')) < ?"
      ).run(now - 90 * day)
    })
    cache = undefined
    return stats
  }
  const port: SensePort = {
    db,
    now: () => engine.now(),
    paused: () => engine.paused || engine.stopped,
    snapshot,
    prepare(id) {
      if (engine.paused || engine.stopped) throw new Conflict('已暂停')
      const f = snapshot().facts.find((s) => s.id === id)
      if (
        !f ||
        f.kind === 'other' ||
        f.kind === 'closed' ||
        f.kind === 'ending' ||
        f.kind === 'birthday'
      )
        throw new Conflict('不可派发')
      const existing = db.prepare('SELECT item FROM requests WHERE key=?').get('sense:' + f.id)
      if (existing) return String(existing.item)
      const cal = db
        .prepare('SELECT data FROM sense_sync WHERE source=?')
        .get(f.source === '国内邮箱' ? '国内日历' : 'Google 日历')
      const free = cal ? JSON.parse(String(cal.data)) : null
      const slots: string[] =
        free && free.syncedAt > engine.now() - 3 * 3600000
          ? free.windows.filter((x: string) => x.slice(0, 10) > shanghai(engine.now()))
          : []
      const notice = f.source === '安卓通知' || f.source === '桌面通知'
      const chat = ['微信', '钉钉', '飞书', '微信资料库', '微信自动同步','微信后台'].includes(f.source)
      const tasks = {
        request: notice ? '仅有通知的事件类别，没有正文。针对该类事件准备一份可执行的核实清单与有条件的下一步，先验证是否仍需处理，不代用户答应、不编造细节、不主动联系他人。' : '对方有具体请求，尚未承诺。给出准备步骤、需核实的缺口和一条不承诺交付日期的回复草稿。',
        renewal: notice ? '仅有通知分类，不知道订阅、金额和扣费日期。准备一张保留与取消的决策卡，列出在原应用要核实的项目。不点击链接，不声称已执行。' :
          '整理一张简明的续费决策卡，说明日期、两种选择、核实渠道及最晚何时检查。不得臆测金额、代扣或建议点击邮件链接。',
        grant:
          '提出两项能利用这笔额度的小型验证，包括试验的验收标准、先查余额和避免额外付费的停止条件。禁止实际调用付费服务。',
        invite: chat || notice
          ? '准备一条简短、自然的合作或访谈意向回复草稿，先确认时效、范围和时间，不能代用户答应。'
          : '写一封自然、简短、有保留的中文回复草稿，先确认邀请是否仍然有效，不能承诺参加或断言奖励有效。' +
            (slots.length
              ? '另列供自己参考的备选时间（北京时间，所查主日历未见占用，未预订）' + slots.join('、')
              : '不编造可用时间。'),
        pledge: '准备兑现承诺前的核对清单和一封带待填项的进展回复草稿，不声称已经交付。',
        waiting: '准备一条礼貌的跟进消息和仍未回复的备选做法。先提醒核对其他渠道。',
        meeting: '准备会前十分钟清单，不猜测主题、参会人或材料。'
      }
      return engine.create(
        {
          title: f.title.trim() + ' · 准备',
          goal:
            '仅生成可用文字，不询问、不发送、不执行任何账号或日历操作。今天是' +
            shanghai(engine.now()) +
            '，信息来自' +
            f.source +
            '，记录日期' +
            shanghai(f.at) +
            '。' +
            f.title +
            '。' +
            f.detail +
            (f.source==='微信后台'?'线索来自通知或未读预览，可能缺少上下文。先核实对象和原始对话，不能认定本人已承诺。':'')+
            tasks[f.kind],
          criteria: ['依据已提供的摘要，区分已知与待确认，不虚构事实，不表示已代用户执行。']
        },
        'sense:' + f.id,
        notice ? f.source : chat ? '聊天发现' : '邮件与日历'
      ).id
    }
  }
  return { port, sync, save, clearChat }
}
