// Import selected exports in the browser; no remote images, HTML evaluation or attachments.
function decode(raw: Uint8Array, charset = 'utf-8') {
  return new TextDecoder(charset.trim().replace(/^gb2312$/i, 'gb18030'), { fatal: true }).decode(raw)
}
function transfer(s: string, encoding: string, charset: string) {
  const data = /base64|^b$/i.test(encoding)
    ? atob(s.replace(/\s/g, ''))
    : /quoted-printable|^q$/i.test(encoding)
      ? s
          .replace(/=\r?\n/g, '')
          .replace(/=([\da-f]{2})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
      : s
  return decode(
    Uint8Array.from(data, (c) => c.charCodeAt(0)),
    charset
  )
}
function message(s: string) {
  const split = s.search(/\r?\n\r?\n/)
  if (split < 0) throw Error('未识别的邮件格式')
  const h = new Map<string, string>()
  for (const line of s
    .slice(0, split)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)) {
    const k = line.indexOf(':')
    if (k > 0) h.set(line.slice(0, k).toLowerCase(), line.slice(k + 1).trim())
  }
  return { get: (k: string) => h.get(k) || '', body: s.slice(split).replace(/^\r?\n\r?\n/, '') }
}
function withoutQuotes(html: string) {
  let depth = 0, start = 0, result = ''
  let quotedTag = ''
  // Gmail 把原信日期放在 blockquote 前的独立引用说明中。
  for (const tag of html.matchAll(/<\/?(blockquote|div|span|p)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const name = tag[1].toLowerCase()
    if (depth && name !== quotedTag) continue
    if (tag[0].startsWith('</')) {
      if (depth && --depth === 0) start = tag.index + tag[0].length
    } else if (depth) {
      depth++
    } else {
      if (name !== 'blockquote') {
        const attr = tag[0].match(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
        if (!attr || !(attr[1] ?? attr[2] ?? attr[3]).split(/\s+/).includes('gmail_attr')) continue
      }
      quotedTag = name
      depth = 1
      result += html.slice(start, tag.index) + ' '
    }
  }
  return depth ? result : result + html.slice(start)
}
function bodyText({ get, body }: ReturnType<typeof message>, sent: boolean, level = 0): string {
  const type = get('content-type') || 'text/plain'
  if (level > 4 || /attachment|filename=/i.test(get('content-disposition')) || /\bname=/i.test(type))
    return ''
  if (/^multipart\//i.test(type)) {
    const boundary = type.match(/boundary\s*=\s*"?([^";\s]+)/i)?.[1]
    if (!boundary) return ''
    const collect = sent && /^multipart\/mixed\s*(?:;|$)/i.test(type)
    const parts: string[] = []
    for (const item of body.split('--' + boundary).slice(1, 40)) {
      if (item.startsWith('--')) break
      const part = bodyText(message(item.replace(/^\r?\n/, '')), sent, level + 1)
      if (!part.trim()) continue
      if (!collect) return part
      parts.push(part)
    }
    return parts.join('\n')
  }
  if (!/^text\/(?:plain|html)/i.test(type)) return ''
  const text = transfer(
    body,
    get('content-transfer-encoding'),
    type.match(/charset\s*=\s*"?([^";\s]+)/i)?.[1] || 'utf-8'
  )
  if (!/^text\/html/i.test(type)) return text
  const html = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  // 已发邮件按行首识别历史邮件头，保留 HTML 中的可见换行。
  const content = sent
    ? withoutQuotes(html).replace(/<\/?(?:hr|br|div|p|li|tr|h[1-6]|section)\b[^>]*>/gi, '\n')
    : html
  return content.replace(/<[^>]*>|&nbsp;/g, ' ')
}
export function eml(bytes: Uint8Array, sent: boolean) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  const m = message(s),
    h = m.get
  const id = h('message-id'),
    at = Date.parse(h('date'))
  if (!id || !Number.isFinite(at)) throw Error('邮件缺少标识或日期')
  const subject = decode(Uint8Array.from(h('subject'), (c) => c.charCodeAt(0)))
    .replace(/(\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, cs, e, value) =>
      transfer(/q/i.test(e) ? value.replaceAll('_', ' ') : value, e, cs)
    )
  return {
    id,
    thread: (h('references') || h('in-reply-to') || id).split(/\s+/)[0],
    sent,
    at,
    subject: subject.slice(0, 600),
    text: bodyText(m, sent).slice(0, 3500),
    reply: !!h('in-reply-to'),
    bulk: !!h('list-unsubscribe')
  }
}
function time(value: string) {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value)
  if (!m) throw Error('不支持的日程时间')
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))
  if (
    new Date(t).toISOString().replace(/[-:]/g, '').slice(0, 15) !==
    value.replace(/Z$/, '').padEnd(9, 'T').padEnd(15, '0')
  )
    throw Error('日程时间无效')
  return m[7] ? t : t - 28800000
}
export function ics(bytes: Uint8Array, accepted: boolean) {
  const s = decode(bytes).replace(/\r?\n[ \t]/g, '')
  const all = Array.from(s.matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)END:VEVENT/g))
  if (!all.length || all.length > 100) throw Error('请选择含 1 到 100 条日程的文件')
  return all.map(([, raw]) => {
    const p = new Map<string, string>()
    for (const line of raw.split(/\r?\n/)) {
      const i = line.indexOf(':')
      if (i <= 0) continue
      const field = line.slice(0, i)
      if (
        /^DTSTART|^DTEND/i.test(field) &&
        /TZID=/i.test(field) &&
        !/TZID=Asia\/Shanghai(?:;|$)/i.test(field)
      )
        throw Error('日历仅支持北京时间或 UTC')
      p.set(field.split(';')[0], line.slice(i + 1))
    }
    if (p.has('RRULE') || p.has('RECURRENCE-ID')) throw Error('请单独导出非重复日程')
    const id = p.get('UID'),
      subject = (p.get('SUMMARY') || '').slice(0, 300)
    if (!id || !p.get('DTSTART')) throw Error('缺少日程标识或开始时间')
    const stamp = p.get('LAST-MODIFIED') || p.get('DTSTAMP')
    return {
      id,
      at: stamp ? time(stamp) : Date.now(),
      subject,
      start: time(p.get('DTSTART')!),
      end: p.get('DTEND') ? time(p.get('DTEND')!) : undefined,
      cancelled: p.get('STATUS') === 'CANCELLED',
      accepted: accepted && p.get('STATUS') !== 'TENTATIVE',
      transparent: p.get('TRANSP') === 'TRANSPARENT'
    }
  })
}
