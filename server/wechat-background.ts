import { z } from 'zod'
import { hash } from './domain.ts'
import type { Batch } from './chat-read.ts'
import { perceive, type ChatMessage } from './chat-perception.ts'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'

const state = z.enum(['ok', 'offline', 'denied', 'unavailable'])
const snapshot = z.object({
  ax: state,
  nc: state,
  minimized: z.boolean(),
  foreground: z.boolean(),
  previews: z.array(z.string().max(4200)).max(120),
  notices: z.array(z.object({ peer: z.string().max(500), body: z.string().max(4200) })).max(40)
})
const unread = /^\[(?:[1-9]\d{0,5}\+?)(?:条|條| messages?)?\]\s*/i
const mention = /^\[(?:有人@我|有人@了我|有人提到了我|Mentioned you)\]\s*/i
const ignored =
  /公众号|服务通知|订阅号|文件传输助手|微信支付|微信团队|企业微信团队|群发助手|File Transfer|Subscriptions/i
const day = 86400000
const clock = /^(\d{1,2})[:：](\d{2})$/
function localTime(time: string, now: number) {
  const m = clock.exec(time)
  if (!m || +m[1] > 23 || +m[2] > 59) return
  const date = new Date(now)
  date.setHours(+m[1], +m[2], 0, 0)
  const at = +date > now ? +date - day : +date
  return now - at <= 3600000 ? at : undefined
}
function preview(raw: string, now: number) {
  const lines = raw
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
  const peer = lines.shift()
  if (!peer || ignored.test(peer)) return
  while (
    lines.length &&
    /^(?:置顶|已置顶|消息免打扰|免打扰|Mute|Muted|Pinned|Do Not Disturb|\[置顶\])$/i.test(lines[0])
  )
    lines.shift()
  while (
    lines.length &&
    /^(?:置顶|已置顶|消息免打扰|免打扰|Mute|Muted|Pinned|Do Not Disturb)$/i.test(lines.at(-1)!)
  )
    lines.pop()
  if (lines.length < 2) return
  const at = localTime(lines.pop()!, now)
  if (at === undefined) return
  const body = lines.join(' ').trim()
  const marker = unread.test(body) || /^(?:[1-9]\d*条未读|[1-9]\d* unread)\s*/i.test(body)
  return {
    peer,
    body: body.replace(unread, '').replace(/^(?:[1-9]\d*条未读|[1-9]\d* unread)\s*/i, ''),
    at,
    marker
  }
}

// Cards have no reliable timestamp. Take a baseline at startup and after a long pause.
// Retain only digests. An old card must not refresh a deadline or undo a cancellation.
export function notificationWindow() {
  const seen = new Map<string, number>()
  let last: number | undefined
  return (rows: z.infer<typeof snapshot>['notices'], now: number) => {
    const baseline = last === undefined || now < last || now - last > 30000
    last = now
    for (const [id, at] of seen) if (now - at > day) seen.delete(id)
    return rows.filter((r) => {
      const id = hash(JSON.stringify([r.peer.trim(), r.body.trim()]))
      const fresh = !baseline && !seen.has(id)
      seen.set(id, now)
      if (seen.size > 4096) seen.delete(seen.keys().next().value!)
      return fresh
    })
  }
}
const freshNotices = notificationWindow()

// Only OS-labelled incoming notifications or unread rows with a clear addressee.
// A preview never establishes a promise made by the owner.
export function backgroundBatch(
  input: unknown,
  now: number,
  filter?: ReturnType<typeof notificationWindow>
): Batch {
  const data = snapshot.parse(input)
  const records = new Map<string, ChatMessage>()
  const hints = new Set<string>()
  let uncertain = 0,
    groups = 0,
    attachments = 0
  function add(peer: string, raw: string, at: number, incoming: boolean) {
    peer = peer.trim()
    let text = raw.trim()
    if (
      !peer ||
      peer.length > 150 ||
      ignored.test(peer) ||
      /^(?:微信|WeChat|Weixin)$/.test(peer) ||
      !text ||
      text.length > 1200
    )
      return
    const tagged = mention.test(text)
    text = text.replace(mention, '').trim()
    if (
      /^(?:\[草稿\]|\[Draft\]|我[:：]|Me:|你收到|收到一条|新消息|\d+条新消息)|验证码|动态码|口令|红包|转账|付款|收款|https?:\/\/|\.\.\.|…|@所有人|@全体/i.test(
        text
      )
    )
      return
    const prefix = /^[^\n:：]{1,60}(?:：|:\s+)/
    if (prefix.test(text)) {
      if (!tagged) {
        groups++
        return
      }
      text = text.replace(prefix, '').trim()
    }
    if (/^\[(?:文件|图片|語音|语音|视频|File|Image|Photo|Video|Voice)\]/i.test(text)) {
      attachments++
      return
    }
    if (!text || /^\[/.test(text)) return
    if (!incoming && !tagged) {
      uncertain++
      if (/邀请.{0,15}(合作|访谈|交流)/.test(text)) hints.add('合作邀请')
      if (/(?:明天|今天|周[一二三四五六日]).{0,18}(?:提交|交付|发给|反馈)/.test(text))
        hints.add('交付日期')
      if (/(?:麻烦|请).{0,15}(?:确认|排查|反馈)/.test(text)) hints.add('待确认请求')
      return
    }
    const thread = hash(JSON.stringify(['wx-background', peer]))
    const id = hash(
      JSON.stringify([thread, Math.floor((at + 28800000) / day), text.replace(/\s+/g, ' ')])
    )
    if (records.has(id)) return
    const m: ChatMessage = { id, thread, at, text, sender: 'other', direct: !tagged, mentioned: tagged }
    const kind = perceive([m], now)[0]?.kind
    if (
      kind === 'invite' ||
      kind === 'request' ||
      (kind === 'closed' && !tagged && /取消|不用|无需|作废/.test(text))
    )
      records.set(id, m)
  }
  for (const raw of data.previews) {
    const item = preview(raw, now)
    if (item) add(item.peer, item.body, item.at, item.marker)
  }
  const notices = filter ? (data.nc === 'ok' ? filter(data.notices, now) : []) : data.notices
  for (const row of notices) add(row.peer, row.body, Math.floor(now / 60000) * 60000, true)
  const mode = data.minimized ? '已最小化' : data.foreground ? '前台' : '后台'
  const status = [
    data.ax === 'ok'
      ? '会话预览 ' + data.previews.length + ' 条（' + mode + '）'
      : data.ax === 'denied'
        ? '请在系统设置 → 隐私与安全性 → 辅助功能中授予 OpenGod 权限'
        : data.ax === 'offline'
          ? '微信未运行'
          : '会话列表暂不可读',
    data.nc === 'ok'
      ? '微信通知 ' + data.notices.length + ' 条'
      : data.nc === 'denied'
        ? data.ax === 'denied'
          ? ''
          : '通知暂不可读'
        : '通知暂不可读',
    groups ? '跳过未指向本人的群聊 ' + groups + ' 条' : '',
    attachments ? '附件预览 ' + attachments + ' 条' : '',
    uncertain ? '方向不明 ' + uncertain + ' 条' : ''
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    messages: [...records.values()],
    scanned: data.previews.length + data.notices.length,
    summary: status,
    visibleHints: [...hints]
  }
}
const run = promisify(execFile)
const file = (name: string) => fileURLToPath(new URL('../scripts/' + name, import.meta.url))
export async function readBackground(now: number, signal: AbortSignal): Promise<Batch> {
  return backgroundBatch(await readSnapshot(signal, false), now, freshNotices)
}
export async function readSnapshot(signal:AbortSignal,desktop:boolean) {
  const windows = process.platform === 'win32'
  if (!windows && process.platform !== 'darwin') throw Error('unsupported')
  const binary = file(windows ? 'windows/WechatBackground.exe' : 'wechat-background')
  const compiled = existsSync(binary)
  const command = compiled ? binary : windows ? 'dotnet' : '/usr/bin/swift'
  const args = compiled
    ? []
    : windows
      ? [file('windows/bin/Release/net8.0-windows/win-x64/WechatBackground.dll')]
      : [file('wechat-background.swift')]
  const r = await run(command, [...args, ...(desktop?['--desktop']:[]), '--pipe'], {
    signal,
    timeout: 9000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8'
  })
  return JSON.parse(r.stdout.replace(/^\uFEFF/, ''))
}
