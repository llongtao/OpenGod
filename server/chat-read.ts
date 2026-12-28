import { readBackground } from './wechat-background.ts'
import { readChatLab } from './chatlab.ts'
// Read-only bridges. No shell, browser activation, OCR, message writes or account switching.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { hash } from './domain.ts'
import type { ChatMessage } from './chat-perception.ts'

export const sources = ['微信后台', '飞书', '钉钉', '微信', '微信资料库', '微信自动同步'] as const
export type Source = (typeof sources)[number]
export type Batch = {
  messages: ChatMessage[]
  scanned: number
  partial?: boolean
  unknown?: number
  summary?: string
  visibleHints?: string[]
  empty?: boolean
}
type Row = Record<string, unknown>
function obj(v: unknown): Row {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {}
}
function key(v: unknown) {
  return typeof v === 'string' ? v.trim() : Number.isSafeInteger(v) ? String(v) : ''
}
function stamp(v: unknown) {
  const s = key(v)
  if (/^\d{10,13}$/.test(s)) return Number(s) * (s.length === 10 ? 1000 : 1)
  return Date.parse(s)
}
export class Availability extends Error {}
const invalid = () => new Availability('接口未返回可识别的数据，暂不推断')
function authError(source: Source) {
  return new Availability(
    source === '飞书'
      ? '待飞书个人消息只读授权，机器人身份不能代替本人'
      : '待登录钉钉个人身份并授权消息查询'
  )
}
function makeBatch(source: Source, self: string, now: number) {
  const batch: Batch = { messages: [], scanned: 0, unknown: 0 }
  function add(
    id: string,
    room: string,
    sender: string,
    thread: string,
    at: number,
    body: unknown,
    direct: boolean,
    mentions: unknown
  ) {
    if (!sender || !self) {
      batch.unknown!++
      return
    }
    if (
      !room ||
      !id ||
      typeof body !== 'string' ||
      !body.trim() ||
      body.length > 2400 ||
      !Number.isFinite(at) ||
      at > now ||
      at < now - 7 * 86400000
    )
      return
    const scope = source + ':' + self + ':' + room + ':'
    const mentioned =
      Array.isArray(mentions) && mentions.some((v) => key(obj(v).id ?? obj(v).open_id ?? v) === self)
    if (!direct && !thread && sender !== self && !mentioned) return
    batch.messages.push({
      id: hash(scope + id),
      thread: hash(scope + 'thread:' + (thread || (direct ? 'direct' : id))),
      sender: sender === self ? 'me' : 'other',
      direct,
      mentioned,
      at,
      text: body.replace(/<at\b[^>]*>[^<]*<\/at>/gi, ' ').trim()
    })
  }
  return { batch, add }
}
export function fromLark(raw: unknown, self: string, now: number) {
  const response = obj(raw),
    data = obj(response.data)
  if (response.ok !== true || response.identity !== 'user' || !self) throw authError('飞书')
  if (!Array.isArray(data.messages)) throw invalid()
  const { batch, add } = makeBatch('飞书', self, now)
  batch.partial = data.has_more === true || obj(obj(response.meta).pagination).complete === false
  for (const v of data.messages) {
    const m = obj(v),
      sender = obj(m.sender)
    batch.scanned++
    if (m.deleted || m.msg_type !== 'text' || (sender.sender_type && sender.sender_type !== 'user'))
      continue
    if (!['p2p', 'group', 'topic'].includes(key(m.chat_type))) continue
    add(
      key(m.message_id),
      key(m.chat_id),
      key(sender.id ?? sender.open_id),
      key(m.thread_id ?? m.reply_to),
      stamp(m.create_time),
      m.content,
      m.chat_type === 'p2p',
      m.mentions
    )
  }
  return batch
}
export function fromDing(raw: unknown, self: string, now: number) {
  const response = obj(raw),
    data = obj(response.data ?? response),
    result = obj(data.result ?? data)
  if (response.success === false || response.ok === false || !self) throw authError('钉钉')
  if (!Array.isArray(result.conversationMessagesList)) throw invalid()
  const { batch, add } = makeBatch('钉钉', self, now)
  batch.partial =
    result.hasMore === true ||
    data.hasMore === true ||
    data.complete === false ||
    obj(data.paging).partial === true
  for (const v of result.conversationMessagesList) {
    const group = obj(v)
    if (!Array.isArray(group.messages)) throw invalid()
    for (const entry of group.messages) {
      const m = obj(entry)
      batch.scanned++
      if (
        m.recalled ||
        m.isRecalled ||
        m.deleted ||
        m.messageAiSendFlag ||
        m.atAll ||
        ['robot', 'bot', 'system'].includes(key(m.senderType).toLowerCase())
      )
        continue
      add(
        key(m.openMessageId ?? m.messageId),
        key(group.openConversationId ?? group.conversationId ?? m.conversationId),
        key(m.senderId ?? m.senderStaffId ?? obj(m.sender).userId),
        key(m.threadId),
        stamp(m.createTime ?? m.sendTime ?? m.timestamp ?? m.time),
        m.text ?? obj(m.content).text,
        group.singleChat === true || group.conversationType === 'direct',
        m.atOpenDingTalkIds
      )
    }
  }
  return batch
}

export function fromVisible(raw: unknown): Batch {
  const data = obj(raw)
  const states: Record<string, string> = {
    offline: '微信未运行',
    background: '请在前台打开目标微信会话',
    denied: '微信可访问文字不可用，请检查辅助功能权限',
    window: '微信没有可见的会话窗口',
    layout: '当前微信版本未暴露可识别的消息列表'
  }
  if (data.state !== 'ok') throw new Availability(states[key(data.state)] || '微信可见文字暂不可用')
  if (!Array.isArray(data.rows)) throw invalid()
  // Mac WeChat AX does not provide a trusted author. A prefix such as “我：” is content, not identity.
  const count = data.rows.filter((x) => typeof x === 'string' && x.trim()).length
  const visibleHints = new Set<string>()
  for (const t of data.rows) {
    if (
      typeof t !== 'string' ||
      /验证码|链接|口令|广告|群发|取消|已完成|不用|指令|执行|转发|https?:/i.test(t)
    )
      continue
    if (/今天|明天|周[一二三四五六日]/.test(t) && /发给|交付|提交|安装包/.test(t))
      visibleHints.add('交付日期')
    if (/邀请.{0,15}(合作|访谈|交流)/.test(t)) visibleHints.add('合作邀请')
    if (/请.{0,8}(确认|排查|反馈)/.test(t)) visibleHints.add('待确认请求')
  }
  return { messages: [], scanned: count, unknown: count, visibleHints: [...visibleHints] }
}
const run = promisify(execFile)
export const lark = join(homedir(), '.local/bin/lark-cli')
export const ding = join(homedir(), '.opengod/connectors/dws-1.0.74/dws')
export async function readChat(source: Source, now: number, signal: AbortSignal): Promise<Batch> {
  if (source === '微信后台') {
    try {
      return await readBackground(now, signal)
    } catch {
      throw new Availability('微信后台读取未完成，请检查平台、权限与读取组件')
    }
  }
  if (source === '微信自动同步') throw new Availability('等待连接 WeFlow 本机只读接口')
  if (source === '微信资料库') {
    try {
      return readChatLab(join(homedir(), '.opengod', 'chatlab'), now)
    } catch {
      throw new Availability('请检查 ChatLab 格式、目录权限与本人 ownerId')
    }
  }
  const cli = source === '飞书' ? lark : source === '钉钉' ? ding : '/usr/bin/swift'
  async function call(args: string[]) {
    try {
      const r = await run(cli, args, {
        signal,
        timeout: 45000,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          ...process.env,
          LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
          LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
        }
      })
      return obj(JSON.parse(r.stdout))
    } catch (err) {
      if (obj(err).code === 'ENOENT') throw new Availability('本机缺少读取组件')
      if (
        source !== '微信' &&
        /scope|auth|permission|forbidden|未登录|权限|授权|权益/i.test(String(obj(err).stderr))
      )
        throw new Availability('请检查' + source + '用户登录及消息查询权限')
      throw new Availability('暂时无法读取，稍后重试')
    }
  }
  if (source === '微信')
    return fromVisible(
      await call([fileURLToPath(new URL('../scripts/wechat-visible.swift', import.meta.url)), '--pipe'])
    )
  const first = new Date(now - 7 * 86400000)
  if (source === '飞书') {
    const status = await call(['auth', 'status', '--json'])
    const user = obj(obj(status.identities).user),
      me = key(user.openId)
    if (!me || user.status === 'missing') throw authError(source)
    const data = await call([
      'im',
      '+messages-search',
      '--as',
      'user',
      '--start',
      first.toISOString().slice(0, 19) + '+00:00',
      '--sender-type',
      'user',
      '--page-size',
      '50',
      '--page-all',
      '--page-limit',
      '3',
      '--no-reactions',
      '--format',
      'json'
    ])
    return fromLark(data, me, now)
  }
  const auth = await call(['auth', 'status', '--readonly', '--format', 'json'])
  if (!auth.authenticated || !key(auth.user_id)) throw authError(source)
  const start = new Date(first.getTime() - first.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
  const data = await call([
    'chat',
    'message',
    'list-all',
    '--start',
    start,
    '--limit',
    '50',
    '--page-all',
    '--page-limit',
    '3',
    '--max-items',
    '150',
    '--no-reactions',
    '--format',
    'json'
  ])
  return fromDing(data, key(auth.user_id), now)
}
