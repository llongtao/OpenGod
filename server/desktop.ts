import { z } from 'zod'
import { hash } from './domain.ts'
import { Conflict, type Engine } from './engine.ts'
import type { Sense } from './sense.ts'
import type { Signal, senseHost } from './sense-host.ts'
import { notificationSignal } from './android-signal.ts'
import { desktopKind } from './desktop-rules.ts'
import { readSnapshot } from './wechat-background.ts'

const snapshot = z.object({
  nc: z.enum(['ok', 'offline', 'unavailable', 'denied']),
  notices: z
    .array(
      z.object({
        app: z.string().min(1).max(180),
        title: z.string().max(500),
        body: z.string().max(4200)
      })
    )
    .max(40)
})
type Card = z.infer<typeof snapshot>['notices'][number]
const source = '桌面通知'
function group(app: string) {
  if (/微信|weixin|wechat|teams|slack|飞书|钉钉|telegram|discord|messages|信息|whatsapp|^qq$/i.test(app))
    return 'chat'
  if (/日历|calendar|zoom|会议/i.test(app)) return 'calendar'
  if (/mail|邮箱|邮件|outlook|spark/i.test(app)) return 'mail'
  if (/航旅|航空|出行|12306|铁路|携程|flight/i.test(app)) return 'travel'
  if (/顺丰|菜鸟|快递|物流|fedex|dhl/i.test(app)) return 'parcel'
  if (/购物|京东|淘宝|amazon/i.test(app)) return 'shopping'
  if (/github|gitlab|商店|store|服务|平台|监控|云/i.test(app)) return 'service'
  return 'other'
}
export function desktopSignal(card: Card, now: number, wechatActive = false) {
  const { app, title, body } = card
  if (
    /opengod|codex|密码|银行|钱包|支付|证券|认证|钥匙串|password|keychain|authenticator|wallet|bank|bitwarden/i.test(
      app
    ) ||
    /opengod/i.test(title)
  )
    return
  if (wechatActive && /微信|wechat|weixin/i.test(app)) return
  const kind = desktopKind(title, body)
  if (!kind) return
  const id = hash(JSON.stringify([app, title, body]))
  // Match closures only with an explicit, unique reference from the same application.
  const refs = [
    ...(title + ' ' + body).matchAll(
      /(运单号|包裹编号|订单号|告警编号|会议号|工单号)[：: ]*([a-z0-9-]{5,32})(?![a-z0-9-])/gi
    )
  ]
  const thread = refs.length === 1 ? hash(JSON.stringify([app, refs[0][1], refs[0][2]])) : id
  if ((kind === 'delivered' || kind === 'cancelled') && thread === id) return
  const fact = notificationSignal({ app: group(app), id, thread, at: now, kind }, now, source)
  if (fact && kind === 'renewal') fact.kind = 'renewal'
  return fact
}

export function desktopHost(
  engine: Engine,
  sense: Sense,
  feed: ReturnType<typeof senseHost>,
  wechatActive: () => boolean,
  read: (signal: AbortSignal) => Promise<unknown> = (signal) => readSnapshot(signal, true)
) {
  const db = engine.db
  let enabled = db.prepare("SELECT value FROM settings WHERE key='desktop'").get()?.value === '1'
  let access = 'idle',
    next = 0,
    last = 0,
    scanned = 0,
    kept = 0
  let flight: AbortController | undefined
  const allowed = () => enabled && sense.isEnabled() && !feed.port.paused()
  function close() {
    flight?.abort()
    flight = undefined
    next = 0
  }
  function enable(on: boolean) {
    if (on && !sense.isEnabled()) throw new Conflict('请先开启主动发现')
    if (enabled === on) return
    close()
    db.prepare("INSERT OR REPLACE INTO settings VALUES('desktop',?)").run(on ? '1' : '0')
    enabled = on
    if (!on) {
      feed.clearChat(source)
      last = scanned = kept = 0
      access = 'idle'
    }
  }
  async function check() {
    if (!allowed() || flight) return
    const ctl = (flight = new AbortController())
    try {
      const result = snapshot.parse(await read(ctl.signal))
      if (ctl.signal.aborted || !allowed()) return
      last = engine.now()
      access = result.nc
      scanned = kept = 0
      if (access !== 'ok') return
      scanned = result.notices.length
      if (!scanned) return
      const skipChat = wechatActive()
      const facts = new Map<string, Signal>()
      for (const card of result.notices) {
        const f = desktopSignal(card, last, skipChat)
        if (f) facts.set(f.id, f)
      }
      if (!facts.size) return
      const has = db.prepare('SELECT 1 FROM sensed WHERE id=?')
      const fresh = [...facts.values()].filter((f) => !has.get(f.id))
      if (!fresh.length) return
      feed.save({ source, syncedAt: last, scanned, kept: fresh.length }, fresh)
      kept = fresh.length
    } catch {
      if (!ctl.signal.aborted) {
        access = 'unavailable'
        last = engine.now()
        scanned = kept = 0
      }
    } finally {
      if (flight === ctl) {
        flight = undefined
        next = engine.now() + (access === 'ok' ? 3000 : 30000)
      }
    }
  }
  return {
    enable,
    close,
    check,
    state: () => ({ enabled, access, last, scanned, kept, platform: process.platform }),
    tick() {
      if (allowed() && engine.now() >= next) void check()
    }
  }
}
