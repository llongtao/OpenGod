import { z } from 'zod'
import { hash } from './domain.ts'
import type { Signal } from './sense-host.ts'

const apps = {
  chat: '聊天',
  mail: '邮件',
  travel: '出行',
  parcel: '快递',
  calendar: '日历',
  shopping: '购物',
  service: '服务',
  other: '其他应用'
}

const events = {
  request: ['收到请求', '在原应用核对请求人、具体事项和期限，确认是否需要本人处理。'],
  invite: ['收到邀请', '核对邀请方、时间和地点，查看日程是否冲突，再决定是否参加。'],
  pickup: ['待取件', '在原应用确认取件地点、开放时间和最晚取件时间。'],
  delivered: ['已送达', '查看配送记录，核对签收人或放置地点，确认是否收到。'],
  delay: ['出现延误', '核对最新预计时间与原定时间，检查后续安排是否受影响。'],
  failure: ['服务或审核异常', '核对告警、构建或审核失败的原因、影响范围和当前状态，先确认是否已恢复。'],
  meeting: ['会议提醒', '核对会议时间、地点或入会方式，确认是否需要出席和准备材料。'],
  renewal: ['续费提醒', '在订阅管理中核对续费日期、金额和自动续费状态，再决定是否续订。'],
  cancelled: ['取消通知', '核对取消的具体事项和生效时间，如涉及费用，查看退款进度。']
} as const

const identifier = z.string().regex(/^[0-9a-f]{64}$/)
const notification = z.strictObject({
  id: identifier,
  thread: identifier,
  at: z.number().int(),
  kind: z.enum(Object.keys(events) as (keyof typeof events)[]),
  app: z.enum(Object.keys(apps) as (keyof typeof apps)[])
})

export function androidSignal(input: unknown, now: number): Signal | undefined {
  return notificationSignal(input, now, '安卓通知')
}

export function notificationSignal(input: unknown, now: number, source:'安卓通知'|'桌面通知'):Signal|undefined {
  const result = notification.safeParse(input)
  if (!result.success || !Number.isFinite(now)) return undefined
  const { id, thread, at, kind, app } = result.data
  if (at > now || at < now - 86_400_000) return undefined

  const [title, detail] = events[kind]
  return {
    id: hash(`${source}:${app}:id:${id}`),
    thread: hash(`${source}:${app}:thread:${thread}`),
    source,
    at,
    kind:
      kind === 'delivered' || kind === 'cancelled' ? 'closed' : kind === 'invite' ? 'invite' : 'request',
    title: `${apps[app]} · ${title}`,
    detail
  }
}
