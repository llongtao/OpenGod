import type { Lookup } from './intent.ts'
import { lookup } from './intent.ts'
export type Evidence = { url: string; at: string; text: string; links: string[] }
export function trending(html: string, url: string): Evidence {
  const rows = html.match(/<article\b[^>]*class="[^"]*Box-row[^"]*"[^>]*>[\s\S]*?<\/article>/gi) ?? []
  const clean = (s = '') =>
    s
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
  const links: string[] = []
  const list: string[] = []
  for (const row of rows) {
    const repo = row.match(/<h2\b[^>]*>[\s\S]*?href="\/([\w.-]+\/[\w.-]+)"/i)?.[1]
    if (!repo || repo.split('/').some((p) => /^\.+$/.test(p))) continue
    const link = 'https://github.com/' + repo
    const desc = clean(row.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1]).slice(0, 220).replaceAll('[','［')
    const delta = clean(row).match(/[\d,]+ stars? (?:today|this week|this month)/i)?.[0]
    links.push(link)
    list.push(
      list.length +
        1 +
        '. [' +
        repo +
        '](' +
        link +
        ')' +
        (delta
          ? ' · ' +
            delta
              .replace(' stars today', ' 今日新增星标')
              .replace(' stars this week', ' 本周新增星标')
              .replace(' stars this month', ' 本月新增星标')
          : '') +
        '\n' +
        desc
    )
  }
  if (!links.length) throw Error('未读到榜单')
  return { url, at: new Date().toISOString(), links, text: list.join('\n\n') }
}
export function plainRanking(goal: string) {
  const rest = goal
    .toLowerCase()
    .replace(
      /可以|麻烦|请|你|帮我|给我|我想|能|否|查询|查一查|查一下|查下|查|看看|看一下|看下|看|发我|列出|来一份|一下|一份|今日|今天|本周|本月|这周|当前|最新|的|上|日榜|周榜|月榜|github|热榜|热门项目|热门仓库|排行榜|趋势榜|trending|吗|吧|呢|啊|[ ?？!！。，,]/g,
      ''
    )
  return lookup(goal)?.kind === 'trending' && !rest
}
export function rankingResult(page: Evidence) {
  const period = page.url.includes('weekly') ? '本周' : page.url.includes('monthly') ? '本月' : '今日'
  return {
    content:
      '[GitHub Trending](' +
      page.url +
      ') · ' +
      period +
      ' · ' +
      new Date(page.at).toLocaleString('zh-CN', { hour12: false }) +
      ' 获取\n\n' +
      page.text,
    changes: [],
    proposals: []
  }
}
export async function readPublic(goal: string, signal: AbortSignal): Promise<Evidence | undefined> {
  const plan: Lookup | undefined = lookup(goal)
  if (!plan?.url) return
  const url = plan.url
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(16000)])
  if (plan.kind === 'trending') {
    const response = await fetch(url, {
      signal: timeout,
      redirect: 'error',
      headers: { 'Accept-Language': 'en-US', Accept: 'text/html' }
    })
    if (!response.ok || !response.body) throw Error('榜单未返回')
    let html = ''
    const decoder = new TextDecoder()
    for await (const chunk of response.body) {
      html += decoder.decode(chunk, { stream: true })
      if (html.length > 3000000) throw Error('页面过大')
    }
    return trending(html, url)
  }
  // A single public document, no user profile, scripts, forms, subresources or redirects.
  const { chromium } = await import('playwright-core')
  timeout.throwIfAborted()
  const browser = await chromium.launch({
    channel: process.platform === 'win32' ? 'msedge' : 'chrome',
    headless: true,
    chromiumSandbox: true,
    timeout: 7000
  })
  const close = () => void browser.close().catch(() => {})
  timeout.addEventListener('abort', close, { once: true })
  try {
    timeout.throwIfAborted()
    const page = await browser.newPage({
      javaScriptEnabled: false,
      serviceWorkers: 'block',
      acceptDownloads: false
    })
    await page.route('**/*', async (r) => {
      const req = r.request()
      if (
        req.url() !== url ||
        req.method() !== 'GET' ||
        !req.isNavigationRequest() ||
        req.redirectedFrom()
      )
        return r.abort()
      try {
        const res = await r.fetch({ maxRedirects: 0, timeout: 9000 })
        if (!res.ok() || !res.headers()['content-type']?.includes('text/html')) return await r.abort()
        await r.fulfill({ response: res })
      } catch {
        await r.abort().catch(() => {})
      }
    })
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 9500 })
    if (
      !response?.ok() ||
      page.url() !== url ||
      !response.headers()['content-type']?.includes('text/html')
    )
      throw Error('网页未返回')
    const text = (
      await page.evaluate(() =>
        (document.querySelector('main') ?? document.body).innerText.slice(0, 11000)
      )
    ).trim()
    if (text.length < 80) throw Error('网页内容不足')
    return { url, text, links: [], at: new Date().toISOString() }
  } finally {
    timeout.removeEventListener('abort', close)
    await browser.close()
  }
}
