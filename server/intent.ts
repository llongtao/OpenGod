// No local state or model output is allowed to grant access to a private resource.
export const profileQuestion = (s: string) =>
  /(?:了解我|对我.{0,6}(?:了解|印象|知道)|关于我.{0,6}(?:记得|知道)|我是谁|记得我|我的偏好|know about me)/i.test(
    s
  )
export const offlineOnly = (s: string) =>
  /(?:不要|不能|不用|别|禁止|无需|不许|不必|不).{0,6}(?:联网|搜索|上网|查网|浏览|外网|查资料)|离线|仅根据|只根据|只用本地|offline|no web|don't (?:browse|search)/i.test(
    s
  )
export function localIntent(s: string, matched: boolean) {
  if (/(?:不要|不用|别|禁止|不能).{0,5}(?:读|检查|查|操作|访问)|只聊|假设|举例|如果|示例/.test(s)) return
  if (
    !matched &&
    !/(?:本地项目|我的项目|这个项目|项目里|本地仓库|本机项目|本地文件|这个仓库|项目源码|当前项目)/.test(
      s
    )
  )
    return
  if (
    !/先别|不[要用]|别改|只读|不改|怎么|如何|方案|建议/.test(s) &&
    /(修复|改掉|改一下|改成|实现|重构|增加|新增|加个|加一个|修改|优化|修一下|补上)/.test(s)
  )
    return 'write'
  if (
    /查|找|看看|看一下|读|分析|检查|审查|梳理|定位|排障|解释|故障|报错|超时|失败|为什么|review|inspect/i.test(
      s
    )
  )
    return 'read'
}
export type Lookup = { kind: 'trending' | 'page' | 'search'; url?: string }
export function allowPublic(s: string) {
  return (
    !offlineOnly(s) &&
    !profileQuestion(s) &&
    s.length <= 900 &&
    !/(?:^|\s)(?:~\/|\/[^\s]+\/)|内网|局域网|本地|日志|公司内部|服务器.{0,8}(?:超时|故障|异常|报错)|配置文件|私有|账号|账户|工资|收入|电话|邮箱|病史|住址|银行卡|薪资|口令|私钥|凭据|localhost|\buat\b|密码|密钥|验证码|令牌|bearer|token|secret|api[_ -]?key|password|@|[a-z\d_-]{32,}|(?:\d+\.){3}\d+|\/Users\/|\\Users\\|不要查|不用查|别查|禁止查|客户资料|手机号|病历|身份证|银行卡|\d{7,}/i.test(
      s
    )
  )
}
export function lookup(s: string): Lookup | undefined {
  if (!allowPublic(s)) return
  if (
    /git\s*hub/i.test(s) &&
    /热榜|趋势榜|热门(?:榜|项目|仓库)|trending|飙升|排行榜/i.test(s) &&
    !/(怎么|如何).{0,6}(?:查|看|爬)|是什么|仿制|做一个|开发一个|不要查|别查/.test(s)
  ) {
    const period = /周|week/i.test(s) ? 'weekly' : /月|month/i.test(s) ? 'monthly' : 'daily'
    const lang = s
      .match(
        /\b(python|javascript|typescript|java|rust|go|swift|ruby|kotlin|php|dart|scala|lua|zig|vue)\b/i
      )?.[1]
      ?.toLowerCase()
    return {
      kind: 'trending',
      url: 'https://github.com/trending' + (lang ? '/' + lang : '') + '?since=' + period
    }
  }
  const link = s.match(/https?:\/\/[^\s，。！、）」】<>]+/i)?.[0]
  if (link) {
    try {
      const u = new URL(link)
      if (
        u.protocol !== 'https:' ||
        u.username ||
        u.password ||
        u.port ||
        u.search ||
        u.hash ||
        !u.hostname.includes('.') ||
        /\.(?:lan|local|internal|corp|test|invalid|home|private)$/.test(u.hostname)
      )
        return
      if (
        [
          'developer.mozilla.org',
          'docs.github.com',
          'nodejs.org',
          'en.wikipedia.org',
          'zh.wikipedia.org',
          'news.ycombinator.com',
          'github.com',
          'www.npmjs.com'
        ].includes(u.hostname) &&
        /^\/[a-zA-Z0-9_./%+-]*$/.test(u.pathname) &&
        !/(logout|login|oauth|settings|delete|unsubscribe)/i.test(u.pathname)
      )
        return { kind: 'page', url: u.href }
    } catch {
      return
    }
    return { kind: 'search' }
  }
  if (
    /(?:我的|我之前|我最近|记忆|以前|刚才|上次|之前说|我们|项目里|个人资料|项目代码|我的电脑)/.test(s) &&
    !/(联网|官网|公开资料)/.test(s)
  )
    return
  if (
    /联网|上网|搜(?:一下|一搜|索|下)|查(?:一查|一下|下|找)|浏览网页|帮我查|最新|实时|今天.{0,12}(新闻|天气|行情|股价|热搜|比赛)|热榜|热搜|近期新闻|近况|官网|官方文档|天气预报|调研|行情|汇率|web search|look up|latest|trending/i.test(
      s
    )
  )
    return { kind: 'search' }
}
