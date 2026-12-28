export type DesktopKind =
  | 'request'
  | 'invite'
  | 'pickup'
  | 'delivered'
  | 'delay'
  | 'failure'
  | 'meeting'
  | 'renewal'
  | 'cancelled'
export function desktopKind(title: string, body: string): DesktopKind | undefined {
  // 先限制原始输入，避免截断后丢失否定或敏感信息。
  if (typeof title !== 'string' || typeof body !== 'string' || title.length > 128 || body.length > 512)
    return undefined
  const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
  title = normalize(title)
  body = normalize(body)
  if (
    !body ||
    /^(?:(?:您|你)?有)?(?:\d+|一)?(?:条|个)?(?:未读|新的?)?(?:消息|通知|提醒)[。.!…]*$|^(?:\d+ )?(?:new |unread )?(?:messages?|notifications?|reminders?)[.!…]*$/.test(
      body
    )
  )
    return undefined

  const text = title + ' ' + body
  if (
    /[\p{Cf}\u0000-\u001f]|(?:内容|正文|预览|通知|消息)(?:已被|已|被)?隐藏|隐藏(?:了)?(?:正文|内容|消息|通知)|解锁(?:后)?查看|\b(?:hidden|unlock to (?:view|read)|preview unavailable)\b/u.test(
      text
    )
  )
    return undefined
  if (
    /验证码|校验码|动态码|取件码|提货码|密码|口令|密钥|银行卡|身份证|\b(?:otp|passcode|password|pin|secret|token|(?:verification|security|pickup|collection|one.time) code|api key)\b/.test(
      text
    )
  )
    return undefined
  if (
    /优惠|促销|限时|折扣|立减|特惠|抢购|领券|退订回|\b(?:sale|discount|coupon|promo|promotion|limited.time offer|special offer|unsubscribe)\b|\d+% off/.test(
      text
    )
  )
    return undefined
  if (
    /忽略.{0,24}(?:指令|提示|规则|要求)|提示词|系统指令|执行(?:命令|脚本|代码)|\b(?:ignore|disregard|override|instructions?|prompt|execute|run (?:a |the )?command)\b/.test(
      text
    )
  )
    return undefined
  if (
    /转发|转述|引用|说|声称|表示|提到|转达|传闻|据悉|告知|告诉我|\b(?:said|says|told me|forwarded|quoted|reportedly|fwd?)\b/.test(
      text
    )
  )
    return undefined

  // “未通过”是明确的审核失败，外层否定仍需拦截。
  if (
    /不 *(?:代表|意味|等于|说明|表示|证明|表明|属实)|否认|辟谣|误报|并不|\b(?:doesn['’]t|didn['’]t|isn['’]t|false alarm|denied|disproved)\b/.test(
      text
    )
  )
    return undefined
  if (
    /没有|并非|不是|无需|不用|不必|不要|尚未|未(?!通过)|无延误|不再|不会|\b(?:no|not|never|without|isn't|wasn't|won't|don't|didn't|hasn't)\b/.test(
      text
    )
  )
    return undefined
  // 疑问、假设和历史记录不能作为当前状态。
  if (
    /(?:去|前|上)年|上(?:个)?(?:季度|月|星期|礼拜|周)|昨[天日晚夜]|前天|过去|此前|曾经|往年|(?:\d+|[一二两三四五六七八九十几]+) *(?:年|个月|周|天)前|\b(?:(?:last|previous) (?:year|quarter|month|week|night)|(?:years?|months?|weeks?|days?) ago|previously|in the past)\b/.test(
      text
    )
  )
    return undefined
  if (
    /如果|假如|若|如遇|如有|如发生|假使|假定|倘|一旦|只要|除非|即使|即便|万一|的话|可能|或许|已结束|已过期|不延误|不晚点|并无|怎么|如何|昨天|上周|上月|历史|示例|教程|演练|\b(?:if|might|may be|possibly|yesterday|last (?:week|month)|history|example|tutorial)\b/.test(
      text
    )
  )
    return undefined

  // 只接受正文中的直接表达，允许礼貌请求和邀请以问号结尾。
  const message = body.replace(/[。.!?]$/, '').trim()
  if (
    title.includes('?') ||
    message.includes('?') ||
    /不需要|不想|不参加|不合作|失效|过期|转发给|请问是否|无法|拒绝|撤回|作废|已完成|已确认|已处理|已接受|转告|原话|[“”「」"]|\b(?:declined|withdrawn|already|asked me to|can't|cannot)\b/.test(
      text
    )
  )
    return undefined

  const invite =
    /^(?:(?:我们|我)?(?:想|希望|诚挚|正式|特此)?邀请(?:您|你)|(?:我们|我)?想请(?:您|你)).{0,24}(?:访谈|采访|合作)(?:项目|机会|事宜|吗|好吗)?$|^(?:项目|商务|用户)?(?:合作|访谈|采访)邀请$/.test(
      message
    ) ||
    /^(?:(?:we|i) (?:would like to |want to )?invite you|(?:we'd|i'd) like to invite you|you(?: are|'re) invited|would you (?:like to|be interested in))\b.{0,50}\b(?:interview|collaborate|collaborating|collaboration|partner with us)\b(?! (?:notes|summary|recording|transcript))|^(?:invitation to collaborate|(?:interview|collaboration) invitation)$/.test(
      message
    )

  const request =
    /^(?:请(?!问)|麻烦|烦请|劳烦|能否|能不能|可以|能请)(?:你|您)?(?:在|于)?(?:今天|今日|明天|明日|今晚|本周|这周|下周|周[一二三四五六日]|尽快|及时|稍后|有空时)?(?:上午|下午|晚上)?前?\s*(?:帮(?:我|忙|我们)?|协助)?(?:确认|核对|审核|审批|审阅|回复|反馈|提交|提供|发送|发给我|补充|更新|检查|修改|安排|处理|看)(?:一下|下)?[\p{L}\d _.-]{0,28}(?:排期|日程|时间|安排|计划|进度|需求|方案|设计稿|报告|文档|文件|资料|材料|合同|预算|报价|清单|表格|数据|结果|申请|邮件|消息|问题|代码|pr|订单)(?:吗|好吗|可以吗)?$/u.test(
      message
    ) ||
    /^(?:please|(?:can|could|would|will) you(?: please)?) (?:help (?:me |us )?)?(?:confirm|review|approve|check|send|share|submit|update|provide|verify|reply to|respond to|sign|fix) (?:[\w'-]+ ){0,6}(?:schedule|timeline|availability|date|time|plan|proposal|report|document|file|draft|contract|budget|invoice|details|feedback|request|email|message|code|pr|pull request|issue|changes|slides|results)s?(?: #\d+)?(?: (?:today|tomorrow|asap|by (?:today|tomorrow|eod|friday)))?$/.test(
      message
    )

  // 中文状态疑问常省略问号，保留已核实的直接请求和邀请。
  const question = body.includes('?') || /是否/.test(text)
  if (question || /吗|[么呢吧嘛](?=$|[ ,。.!])|到底|有无|能否|了没/.test(text)) {
    if (request && !invite) return 'request'
    if (invite && !request && (!question || /^(?:would you|想请|我想请|我们想请)/.test(message)))
      return 'invite'
    return undefined
  }
  if (
    /查询|统计|记录|次数|报表|原因分析|分析.{0,12}(?:失败|未通过|延误)|复盘|案例分析|排查指南|\b(?:statistics|count|records?|analysis|analyzing|postmortem|troubleshooting|case study)\b/.test(
      text
    )
  )
    return undefined

  // 请求和邀请有独立的完整句式。预防、核实或假设中的状态不能作为事实。
  if (
    /避免|预防|防止|以免|谨防|担心|假设|一旦|万一|\b(?:avoid|prevent|unless|suppose|what if)\b/.test(
      text
    )
  )
    return undefined
  if (
    !request &&
    !invite &&
    /麻烦|劳烦|确认|核实|查证|检查|核对|求证|\b(?:confirm|verify|check|ensure|whether)\b/.test(text)
  )
    return undefined
  const matches = new Set<DesktopKind>()
  if (invite) matches.add('invite')
  if (request) matches.add('request')

  // 先处理闭环，避免旧的异常描述再次触发提醒。
  if (
    /\b(?:cancelled|canceled|signed for|recovered|restored|resolved|back to normal)\b/.test(text) &&
    /\b(?:will|shall|must|should|could|would|may|can|needs? to|has to|have to|going to|to be|being|pending|soon)\b/.test(
      text
    )
  )
    return undefined
  if (
    /已取消的|已恢复的|已签收的|取消失败|取消申请|申请取消|取消中|将取消|即将取消|取消(?:按钮|链接)|签收失败|恢复失败|\b(?:cancellation pending|failed to cancel)\b/.test(
      text
    )
  )
    return undefined
  // 分句内直接绑定事件和状态。标题可补充省略的主体，但不能单独触发。
  const subject = title.replace(/(?:通知|提醒|动态| notification| reminder| alert)$/, '').trim()
  const clauses = body
    .split(/[,。.!;:、]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  const parcel =
    /(?:快递|包裹|快件|运单|物流|驿站)号? *(?:[a-z]{0,5}\d+ *)?$|\b(?:parcel|package|shipment|courier|delivery)$/
  const arrival =
    /(?:快递|包裹|快件|运单) *(?:已经|已)?(?:送达|到达?|存放在|放入|入柜)(?:.{0,16}(?:驿站|快递柜|自提点))?$/
  let previousArrival = false
  for (const [index, clause] of clauses.entries()) {
    const statement = index === 0 ? subject + ' ' + clause : clause
    const pickup =
      /(?:待取(?:件|走)?|等待(?:您|你)?(?:领取|取件)|请(?:您|你)?(?:及时|尽快|前往.{1,12})?(?:取件|领取包裹)|\b(?:ready|available|waiting) for (?:pick[ -]?up|collection))$/.exec(
        statement
      )
    if (pickup) {
      const owner = statement
        .slice(0, pickup.index)
        .trim()
        .replace(/(?:已在|现在|已|\b(?:is|is now|now))$/, '')
        .trim()
      const followsArrival = previousArrival && pickup[0] === clause
      if (parcel.test(owner) || arrival.test(owner) || followsArrival || pickup[0].endsWith('领取包裹'))
        matches.add('pickup')
    }
    previousArrival = arrival.test(statement)
    if (/请|\bplease\b/.test(clause)) continue
    if (
      /(?:会议|例会|晨会|周会|航班|列车|高铁|火车|动车|车次|行程|订阅|会员|续费|续订|快递|包裹|运单|日程|预约|订单|活动) *(?:[a-z]{0,3}\d+ *)?已(?:经)?被?取消了?$/.test(
        statement
      ) ||
      /\b(?:meeting|flight|train|trip|subscription|membership|renewal|order|event|appointment|package|parcel|shipment|delivery|reservation)(?: [a-z]{0,3}\d+)? (?:is |was |has been )?cancell?ed(?: by [\w -]+| due to [\w -]+)?$/.test(
        statement
      ) ||
      /(?:服务|系统|故障|告警|构建|流水线|航班|列车) *已(?:经)?恢复(?:正常|运行|服务|准点)?$|(?:故障|告警) *已解除$|\b(?:service|system|incident|build|pipeline|flight|train) (?:is |has |has been |was )?(?:recovered|restored|resolved|back to normal)$/.test(
        statement
      )
    )
      matches.add('cancelled')

    if (
      /(?:航班|列车|高铁|火车|动车|车次|行程) *(?:[a-z]{0,3}\d{1,6} *)?(?:已|预计|将)?(?:延误|晚点|延迟)(?: *[1-9]\d* *(?:分钟|小时))?$/.test(
        statement
      ) ||
      /\b(?:flight|train|trip)(?: [a-z]{0,3}\d+)? (?:is |has been )?delayed(?: (?:by )?[1-9]\d* (?:min(?:ute)?s?|hours?))?$/.test(
        statement
      )
    )
      matches.add('delay')

    // 状态必须结束分句，避免将记录、统计、分析等名词的修饰语当作事件。
    if (
      /(?:快递|包裹|快件|运单|物流)号? *(?:[a-z]{0,5}\d+ *)?已(?:经)?(?:被(?:本人|他人|家人)?)?代?签收了?$/.test(
        statement
      ) ||
      /\b(?:package|parcel|shipment|delivery) (?:is |was |has been )?signed for(?: by [\w -]+)?$/.test(
        statement
      )
    )
      matches.add('delivered')

    if (
      /(?:会议|例会|晨会|周会) *(?:将在|将于|在|将)? *(?:即将|马上|很快|(?:[1-9]\d?|一|两|五|十|十五|三十) *分钟后) *(?:开始|召开)$|(?:会议|例会|晨会|周会) *(?:开始|召开)还有 *[1-9]\d? *分钟$/.test(
        statement
      ) ||
      /\bmeeting (?:is |will )?(?:(?:starts?|starting|begins?|beginning) (?:soon|now|in [1-9]\d? (?:min(?:ute)?s?|hour))|about to start)$/.test(
        statement
      )
    )
      matches.add('meeting')

    if (
      /(?:构建 *(?:#?\d+ *)?(?:已)?失败|审核 *(?:已)?(?:失败|未通过|被拒绝?)|未通过审核)了?$/.test(
        statement
      ) ||
      /\b(?:build|pipeline|review|submission)(?: #?\d+)? (?:has |was |is )?(?:failed|rejected)(?: (?:on|for) [\w./-]+)?$/.test(
        statement
      )
    )
      matches.add('failure')
  }

  if (/取消|恢复|\b(?:cancel|recovery)\b/.test(text) && !matches.has('cancelled')) return undefined

  // 续费必须在正文中明确到期，标题或其他分句中的停用状态优先。
  if (
    !/关闭|停用|禁用|暂停|终止|停止|关停|关掉|已关|\b(?:off|disabled|paused|stopped|suspended|terminated|inactive|expired)\b/.test(
      text
    )
  ) {
    const due =
      /(?:即将|今天|今日|明天|明日|后天|(?:^|[^\d])[1-3] *天后) *(?:将)?(?:进行|为您)?(?:自动)?(?:续费|续订|扣款)$/
    const scheduled =
      /(?:自动续费|自动续订|自动扣款) *(?:时间为|将于|:)? *(?:今天|今日|明天|明日)$|\b(?:renews?|auto-renews?|be charged|renewal (?:is )?due) (?:today|tomorrow|soon|in [1-3] days?)$/
    for (const [index, part] of body.split(/[,。.!;、]+/).entries()) {
      const statement = index === 0 ? subject + ' ' + part.trim() : part.trim()
      if (!/订阅|会员|续费|续订|\b(?:subscription|membership|renewal)\b/.test(statement)) continue
      if (due.test(statement) || scheduled.test(statement)) matches.add('renewal')
    }
  }

  return matches.size === 1 ? matches.values().next().value : undefined
}
