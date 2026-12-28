const patterns: [string, RegExp][] = [
  ['域名解析失败', /ENOTFOUND|EAI_AGAIN|UnknownHostException|no such host|域名解析失败/i],
  [
    '建连超时',
    /connect(?:ion)?[ _-]*(?:timed? ?out|timeout)|ConnectTimeoutException|建连超时|连接超时/i
  ],
  ['连接被拒', /ECONNREFUSED|connection refused|拒绝连接/i],
  ['连接重置', /ECONNRESET|connection reset|连接重置/i],
  [
    'TLS 握手或证书异常',
    /SSLHandshakeException|tls handshake (?:timeout|failed)|certificate (?:expired|verify failed)|证书过期/i
  ],
  ['读取超时', /read[ _-]*timed? ?out|读取超时/i],
  ['其他超时', /ETIMEDOUT|timed? ?out|超时/i]
]

// The browser keeps the raw log. Only a fixed vocabulary and counters leave it.
export function summarizeLog(text: string, filter: string) {
  const counts = patterns.map(() => 0)
  let total = 0
  const needle = filter.trim().toLowerCase()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || !line.toLowerCase().includes(needle)) continue
    total++
    const n = patterns.findIndex(([, re]) => re.test(line))
    if (n >= 0) counts[n]++
  }
  const findings = patterns.flatMap(([label], n) => (counts[n] ? [label + ' ' + counts[n] + ' 行'] : []))
  return (needle ? '筛选后' : '全部') + total + ' 行，' + (findings.join('，') || '未匹配已知网络异常')
}
