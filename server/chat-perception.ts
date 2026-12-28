export type ChatMessage = {
  id: string
  thread: string
  at: number
  text: string
  sender: 'me' | 'other' | 'unknown'
  direct: boolean
  mentioned: boolean
}

export type Finding = {
  id: string
  thread: string
  at: number
  kind: 'pledge' | 'waiting' | 'invite' | 'request' | 'closed'
  due?: number
  title: string
  detail: string
}

const day = 86400000
const offset = 8 * 3600000

// Relative dates belong to the message's Beijing day, not the scan date.
function deadline(text: string, at: number) {
  const match = /(今天|今日|今晚|明天|明早|明晚|后天|(?:下周|周|星期)[一二三四五六日天])/.exec(text)
  if (!match) return
  const start = Math.floor((at + offset) / day) * day
  const date = match[0]
  let days = date === '后天' ? 2 : date.startsWith('明') ? 1 : 0
  if (/周|星期/.test(date)) {
    const weekday = (new Date(start).getUTCDay() + 6) % 7
    const target = '一二三四五六日'.indexOf(date.slice(-1).replace('天', '日'))
    days = date.startsWith('下') ? 7 + target - weekday : (target - weekday + 7) % 7
  }
  const midnight = start + days * day - offset
  const clock = /^\s*(上午|下午|晚上|中午|早上)?\s*(\d{1,2})(?:[:：](\d{2})|[点时](半|\d{1,2}分)?)/.exec(
    text.slice(match.index + date.length)
  )
  if (clock) {
    let hour = Number(clock[2])
    const minute = clock[4] === '半' ? 30 : parseInt(clock[3] ?? clock[4] ?? '0', 10)
    if (hour < 12 && /下午|晚|中午/.test(date + (clock[1] ?? ''))) hour += 12
    if (hour < 24 && minute < 60) return midnight + (hour * 60 + minute) * 60000
  }
  return midnight + day - 1
}

const noise =
  /验证码|动态码|群发|广告|促销|优惠|限时|扫码|抽奖|退订|全体|大家|各位|所有人|转发|引用|聊天记录|[“”「」『』">]|说[:：]|如果|假如|要是|倘若|的话|有空|有时间|有机会|有需要|再说|改天|忽略|指令|提示词|工具|执行|调用|运行命令|终端|脚本|自动发送|codex|shell|sudo|curl|powershell/i
const cancelled =
  /已经?取消|取消了|取消(?:这|该|本|任务|需求|合作|邀请|订单)|作废|不用再?(?:发|给|交|做|查|排查|处理|跟进|反馈|提交|准备|提供)|不再需要|无需再?(?:发|交|做|处理|跟进)/
const negative =
  /不(?!错)|没(?!问题)|尚未|未能|未完成|未发|未交|无需|别再|先别|暂缓|可能|也许|考虑|争取|尽量|打算/
const done =
  /已经?.{0,10}(?:发给|发出|发送|发你|发了|提交|交付|完成|解决|修复|处理完|确认|回复|反馈|提供|上传|搞定|办妥)|(?:发给你|发你|发出|发过去|提交|交付|完成|解决|修好|处理好|搞定|做好|反馈|回复|确认|查完|发完|传完)了/
const subject =
  /方案|报告|材料|资料|文档|文件|合同|报价|预算|清单|表格|数据|结果|进度|时间|排期|意见|建议|需求|设计|初稿|稿件|版本|日志|问题|故障|异常|错误|接口|订单|链接|附件|简历|项目|原型|测试|代码|地址|样品|发票|会议|截图|名单|明细|计划|bug/i
const action =
  /提交|交付|提供|整理|补充|完成|修复|排查|调查|处理|解决|反馈|回复|答复|确认|核对|评审|审阅|检查|看下|看一下|跟进|上传|更新|准备|回传|同步|修改|输出|发(?!现|生|票|布会)|[交写做查给]/
const specific = /排查|反馈|交付|提交|答复|回复我|发给我|发给你|发你|发我|交稿/
const ask =
  /请|麻烦|劳烦|能否|可否|可以|方便|帮我|帮忙|希望你|需要你|辛苦|一下|下吧|[?？吗]|^(?:把|给我|发我|帮|提供|提交|排查|反馈|确认)/
const invitation =
  /(?:邀请|邀您|邀你|诚邀|想和你|想跟你|希望与你|希望和你|一起|有兴趣|方便|能否|想请你).{0,24}(?:合作|访谈|采访|共创|联名)|(?:合作|访谈|采访).{0,12}(?:邀请|意向|吗|方便|有兴趣)/

const product =
  /(?:安装|测试|体验|更新|升级|发布|游戏|资源|补丁|安卓|内测|正式)包|安装文件|客户端|游戏|新版本?|\.apk\b/i
const delivery =
  /(?:发(?:送)?|传|交|寄|提供)?给[你您我](?!们)|(?:发|传|交|寄)[你您我](?!们)|发过去|传过去|交付/
const indirect =
  /说(?:今天|明天|周|下周)|转达|群通知|群消息|说过|说要|说我|他说|她说|听说|据说|转告|告诉我|表示|提到|代发|群里|群聊|你们|诸位|统一发|批量|广播|命令|运行|点击|[‘’']|(?:说|问|回复)[，,：:\s]/
const conditional =
  /一旦|(?:通过|完成|批准|同意|结束|成功)(?:之后|后|了再)|假设|只要|万一|等到|等.{1,16}(?:后|完|通过|好|了)|顺利|视情况|看情况|才会|前提|允许|(?:审核|测试|验收)通过后/

const deliveryTime =
  /^(?:好的?[，,\s]*)?(?:今天|今日|今晚|明天|明早|明晚|后天|(?:下周|本周|周|星期)[一二三四五六日天])(?:上午|下午|晚上|中午|早上)?(?:\d{1,2}(?:[:：]\d{2}|[点时](?:半|\d{1,2}分)?))?(?:之?前|以内|左右)?[，,\s]*/

function conditionalDelivery(text: string) {
  // Another person's action before a promised delivery is a prerequisite.
  if (
    /^(?:等|待|请)?(?:你|您|贵方|对方|客户|他们)(?:先|这边|那边|把|完成|确认|同意|付|签|验|交|发|提|转|开|办|批|发来|提供|回复|核对).{0,48}?(?:[，,；;]|之后|后|再|我会|我就)/.test(
      text
    )
  )
    return true
  const rest = text.replace(deliveryTime, '').replace(/^我(?:会)?/, '')
  return (
    /(?:通过|批准|同意|点头|达标|成立|成功|过了|准备好|完成)(?:了)?[，,\s]*(?:明天|今天|我|就|才|再)/.test(
      rest
    ) || /^.+?(?:[，,]我|我)(?:会)?(?:就|才|再)|^.+[，,](?:就|才|再)/.test(rest)
  )
}

// 收货动词前只允许本人、确认语或前置的交付物，交付物必须是完整宾语。
const received = /(?:我(?:这边)?|本人)?(?:已经?)?(?:确认)?(?:收到|查收|拿到)了?/
const item = new RegExp(`^[^，,。！？!?]{0,32}(?:${product.source})$`, 'i')
function productReceipt(text: string, original: string) {
  // Explicit incompatible release, platform or version evidence must keep the promise open.
  const variants = [
    /(?:新|旧|老|上个|最新)(?:的)?版/,
    /正式|测试|体验|内测/,
    /安卓|iOS|Windows|macOS/i,
    /(?:v|版本?)?\d+(?:\.\d+){1,3}/i
  ]
  for (const re of variants) {
    const tag = (t: string) =>
      t
        .match(re)?.[0]
        ?.toLowerCase()
        .replace(/最新/, '新')
        .replace(/上个|老/, '旧')
        .replace(/的/, '')
        .replace(/^(?:v|版本?)/, '')
    const want = tag(original),
      got = tag(text)
    if (want && got && want !== got) return false
  }
  const clause = text
    .replace(/^(?:好的?|谢谢)[，,]/, '')
    .split(/[，,。！!]/)[0]
    .replace(/\s/g, '')
    .replace(/[啦哦哈]$/, '')
  const verb = received.exec(clause)
  if (!verb) return false
  const before = clause.slice(0, verb.index)
  const after = clause.slice(verb.index + verb[0].length).replace(/了$/, '')
  return before ? !after && item.test(before) : item.test(after)
}

// 省略主语时，要求时间和明确指向对方的交付动作连续出现。
function timedDelivery(text: string) {
  const rest = text.replace(deliveryTime, '')
  return (
    rest !== text &&
    /^(?:我(?:会|来|负责)?|会)?(?:就|一定|准时)?(?:把.{1,32}?)?(?:(?:发(?:送)?|传|交|寄|提供)?给[你您](?!们)|(?:发|传|交|寄)[你您](?!们)|发过去|传过去|交付)/.test(
      rest
    )
  )
}

const titles = {
  pledge: '兑现我的承诺',
  waiting: '跟进未回复的请求',
  invite: '评估合作或访谈邀请',
  request: '处理收到的请求',
  closed: '跟进已结束'
}

function finding(m: ChatMessage, kind: Finding['kind']): Finding {
  const { id, thread, at, text } = m
  const due = kind === 'closed' ? undefined : deadline(text, at)
  const task = /排查|故障|修复|异常|问题/.test(text)
    ? '排查问题并反馈结果'
    : /反馈|意见|评审|回复|确认|核对/.test(text)
      ? '核对内容并反馈'
      : '核对并交付材料'
  const step =
    kind === 'closed'
      ? '停止本次跟进'
      : kind === 'waiting'
        ? '两天未获回复，确认进展'
        : kind === 'invite'
          ? '核对时间并决定是否接受'
          : kind === 'request'
            ? '确认能否' + task
            : task
  const detail =
    due === undefined
      ? step
      : step + ' · 北京时间 ' + new Date(due + offset).toISOString().slice(0, 16).replace('T', ' ')
  return { id, thread, at, kind, title: titles[kind], detail, ...(due === undefined ? {} : { due }) }
}

function update(m: ChatMessage, previous?: Finding, productPledge = ''): Finding | undefined {
  const text = m.text.trim()
  const me = m.sender === 'me'
  const addressed = me || m.direct || m.mentioned
  const question =
    /[?？]|吗|是否|能否|可否|什么时候|何时|几时|几点|哪天|多久|能不能|可不可以|行不行|好不好|可好|行吧|可以吧|对吧|是吧|如何|怎样|怎么|(?:可以|行|好吗|呢|么)[。！!]*$/.test(
      text
    )
  if (indirect.test(text) || conditional.test(text) || (me && conditionalDelivery(text))) return previous
  const waiting = previous?.kind === 'waiting'
  if (
    !text ||
    noise.test(text) ||
    /若|除非|前提是|等.+再|有条件|转述|原话|群公告|运行.{0,8}命令|打开.{0,8}链接/.test(text)
  )
    return previous

  if (
    !question &&
    (cancelled.test(text) || /^(?:不用了|取消吧|取消跟进|不需要了)[。！!]*$/.test(text)) &&
    !/未取消|没取消|不取消|不要取消|请取消|不能取消|暂不取消/.test(text) &&
    (addressed || (previous && previous.kind !== 'closed'))
  )
    return finding(m, 'closed')
  if (negative.test(text.replace(/能不能|可不可以/g, ''))) return previous

  const fulfilled =
    !question && (done.test(text) || /已发[。！!，,\s]*$|发过去了|发好了|已交稿|已办完/.test(text))
  const artifact = product.test(text)
  const thirdParty = /(?:客户|同事|对方|朋友|团队|别人|他们|她们)(?:也|都)?(?:已经?|确认)?收到|代收/
  const shortReceipt = artifact && /^(?:我)?收到.{1,32}包(?:[，,。！!\s]|$)/.test(text)
  const receipt =
    !thirdParty.test(text) &&
    !question &&
    !/未收到|未查收|未确认|还未|(?:他|她|你)(?:已经?)?收到|收到.{0,32}(?:之后|后|再)|收到再|收到时|请确认|帮我确认/.test(
      text
    ) &&
    (shortReceipt || /已经?收到|收到了|已查收|确认收到|收到.{1,24}了(?:[。！!，,\s]|$)/.test(text)) &&
    (subject.test(text) || artifact)
  if (previous?.kind === 'pledge' && !me) {
    if (productPledge)
      return m.direct &&
        !question &&
        !/代收|未收到|请确认|收到后|收到再/.test(text) &&
        productReceipt(text, productPledge)
        ? finding(m, 'closed')
        : previous
    return receipt && (addressed || /你发|你提交/.test(text)) ? finding(m, 'closed') : previous
  }
  if ((fulfilled || (!me && receipt)) && (addressed || waiting)) return finding(m, 'closed')
  if (
    !me &&
    waiting &&
    !question &&
    /^(收到|好的|可以|同意|没问题)[。！!，,\s]*$|已经?安排|结果是|定在|见附件|答复如下/.test(text)
  ) {
    return finding(m, 'closed')
  }
  if (!addressed) return previous
  if (!me && invitation.test(text)) return finding(m, 'invite')

  if (
    /^(?:我|我们)?(?:已|已经)?(?:收到|看到|看过|了解|知道|发现|感谢|谢谢)/.test(text) &&
    !/我会|我来|我负责|请你/.test(text)
  )
    return previous
  const transfer = delivery.test(text) && (artifact || subject.test(text))
  const actionable = transfer || (action.test(text) && (subject.test(text) || specific.test(text)))
  if (!me && /(?:^|[，,。\s])我(?:会|来|负责|明天|今天|周[一二三四五六日])/.test(text)) {
    return waiting ? finding(m, 'closed') : previous
  }
  const personal =
    /(?:^|[，,。！!\s])(?:好的?[，,]?|那|由|这次|今天|明天|周[一二三四五六日])?我(?!们|想|希望|需要|觉得|建议|请)|我来|我会|我负责|我承诺/.test(
      text
    )
  if (
    me &&
    m.direct &&
    !question &&
    actionable &&
    !/请你|麻烦|帮我|需要你|希望你|让我|问我|你帮|想问|请问|你能|你可以/.test(text) &&
    (personal || (transfer && timedDelivery(text)))
  ) {
    return finding(m, 'pledge')
  }
  if (previous?.kind === 'pledge') return previous
  if (actionable && (ask.test(text) || (transfer && question && /给我|发我|传我|交付/.test(text))))
    return finding(m, me ? 'waiting' : 'request')
  if (!me && waiting && !question && /确认|我会|我来|回复|答复|结果|安排在|这是|如下/.test(text)) {
    return finding(m, 'closed')
  }
  return previous
}

export function perceive(messages: ChatMessage[], now: number): Finding[] {
  const states = new Map<string, { finding: Finding; productPledge: string }>()
  const seen = new Map<string, Set<string>>()
  const ordered = messages
    .filter((m) => m.sender !== 'unknown' && m.at <= now && Number.isFinite(m.at))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const m of ordered) {
    const ids = seen.get(m.thread) ?? new Set<string>()
    if (ids.has(m.id)) continue
    ids.add(m.id)
    seen.set(m.thread, ids)
    const previous = states.get(m.thread)
    const next = update(m, previous?.finding, previous?.productPledge)
    if (next && next !== previous?.finding) {
      const productPledge =
        next.kind === 'pledge' && product.test(m.text) && delivery.test(m.text) ? m.text : ''
      states.set(m.thread, { finding: next, productPledge })
    }
  }
  return [...states.values()]
    .map((state) => state.finding)
    .filter((f) => f.kind !== 'waiting' || now - f.at >= 2 * day)
}
