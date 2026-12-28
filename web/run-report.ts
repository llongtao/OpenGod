import { parsePatch } from 'diff'
import type { Item } from '../server/domain.ts'
import type { TestEvidence } from '../server/project-types.ts'
import { patchStats } from './patch-stats.ts'
import { buildRunCenter, callSummary, runLabels } from './run-center.ts'

const missing = '未记录'
function time(at: number) {
  const d = new Date(at)
  return Number.isFinite(d.getTime()) ? d.toISOString() : missing
}
function verdict(ok?: boolean) {
  return ok == null ? missing : ok ? '通过' : '未通过'
}

// 派发后 wait 会被清除。只在等待栏和时间线识别调度器生成的完整原因及事件，
// 不能仅凭事件前缀放行正文。旧项目未开启连续运行时，限流会进入普通重试。
function isWaitRecord(message: string) {
  if (/^Codex (?:额度不足|请求限流)，稍后自动重试$/.test(message)) return true
  const event = /^(?:已自动恢复 · (.+)|(.+)，到期自动继续)$/.exec(message)
  const reason = event?.[1] ?? event?.[2] ?? message
  return (
    /^Codex (?:额度不足|请求限流)$/.test(reason) ||
    reason === '24 小时调用已达上限' ||
    reason === '新版本通过用例增加，等待自动返工' ||
    /^项目节流：每 \d+ 分钟最多 \d+ 次$/.test(reason) ||
    /^连续 \d+ 次验收未通过，等待自动返工$/.test(reason)
  )
}

function directoryFilter(p: NonNullable<Item['project']>) {
  // 项目只保留当前快照，历史证据中的路径按存储布局识别。
  const paths: (string | RegExp)[] = []
  for (const path of [p.snapshot, p.base]) {
    if (!path) continue
    paths.push(path)
    const home = path.match(/^(.*)[\\/](?:runs|projects)[\\/][^\\/]+[\\/](?:snapshot|base)$/)?.[1]
    if (!home) continue
    const prefix = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const history = new RegExp(prefix + String.raw`[\\/]runs[\\/][\w.-]+[\\/](?:snapshot|work)\b`, 'g')
    paths.push(history)
  }
  paths.push(
    /(?:(?:[A-Za-z]:)?[\\/]|\b)(?:[^\\/\s`"<>，。；：]+[\\/])*?(?:runs[\\/][\w.-]+[\\/](?:snapshot|work)|projects[\\/][\w.-]+[\\/]base)\b/g
  )
  return (text: string) => {
    for (const path of paths) text = text.replaceAll(path, '[内部目录]')
    return text
  }
}

// 自由文本可能引用任一版本的原始证据，统计数字和文件名独立生成。
function reportText(item: Item, hidePaths = directoryFilter(item.project!)) {
  const p = item.project!
  const evidence = new Set<string>()
  // 匹配时忽略大小写，替换时仍使用原文的下标和标点。
  function fold(text: string) {
    const lower = text.toLowerCase()
    if (lower.length === text.length) return lower
    return Array.from(text, (char) => {
      const folded = char.toLowerCase()
      return folded.length === char.length ? folded : char
    }).join('')
  }
  // 业务名称仅豁免完全匹配的补丁文本行，日志证据仍优先脱敏。
  const names = new Set(item.spec.choice?.options.map(option => option.label) ?? [])
  for (const { answer, options } of p.history ?? []) {
    if (answer !== undefined && options[answer]) names.add(options[answer].label)
  }
  for (const value of [item.spec.title, item.spec.goal]) {
    for (const match of (value ?? '').matchAll(/「([^「」\r\n]{1,80})」|“([^“”\r\n]{1,80})”/gu))
      names.add(match[1] ?? match[2])
  }
  function collect(raw?: string, patch = false) {
    if (!raw) return
    for (const line of hidePaths(raw).split(/\r?\n/)) {
      if (patch && (!/^[+ -]/.test(line) || /^(?:---|\+\+\+) /.test(line))) continue
      const body = (patch ? line.slice(1) : line).trim()
      if (patch && names.has(body)) continue
      if (body && body !== '[内部目录]') evidence.add(fold(body))
    }
  }
  for (const t of [p.baseline, ...(p.previousBaselines ?? []), ...(p.tests ?? [])]) collect(t?.output)
  for (const r of item.results ?? []) {
    collect(r.checks?.[0]?.detail)
    collect(r.text, true)
  }
  const omitted = '[原始证据已省略]'
  // 直接按原始证据索引，优先匹配最长的完整片段，不要求前文出现引用提示。
  // 仅工作台自身名称、单字、纯数字和标点有歧义，需要额外的引用边界。
  const phrases = new Map<string, string[]>()
  const needsCitation = new Set<string>()
  for (const body of evidence) {
    if (/^(?:codex|opengod|.|\d+)$/u.test(body) || !/[\p{L}\p{N}]/u.test(body)) needsCitation.add(body)
    const bucket = phrases.get(body[0]) ?? []
    bucket.push(body)
    phrases.set(body[0], bucket)
  }
  for (const bucket of phrases.values()) bucket.sort((a, b) => b.length - a.length)
  // 中文叙述可以紧贴标识符；其他语言的字母、组合符和数字也可能是标识符的一部分。
  const identifier = /^(?!\p{Script=Han})[\p{L}\p{M}\p{N}_-]/u
  function inline(line: string, review: boolean) {
    const folded = fold(line)
    // 仅为有歧义的短词补充引用信息。
    const starts = new Map<number, 'explicit' | 'ambiguous'>()
    const cue = /(?:引用|摘录|引述|原文|(?:测试)?(?:输出|日志)|补丁(?:片段)?|\bstdout|\bstderr)(?:了|为)?\s*[:：]?\s*/gi
    const source = /^[\p{Script=Han}\d\s]*[中里内的]\s*[:：]?\s*/u
    function mark(at: number, kind: 'explicit' | 'ambiguous') {
      const description = source.exec(line.slice(at))
      const positions = description ? [at, at + description[0].length] : [at]
      for (const pos of positions) {
        const quote = /^[“「"'`]\s*/.exec(line.slice(pos))
        if (quote) starts.set(pos + quote[0].length, 'explicit')
        if (!starts.has(pos) || kind === 'explicit') starts.set(pos, kind)
      }
    }
    if (needsCitation.size) {
      for (const match of line.matchAll(cue)) {
        const ambiguous = /^(输出|日志|补丁)$/.test(match[0].trim())
        mark(match.index + match[0].length, ambiguous ? 'ambiguous' : 'explicit')
      }
    }
    // 并列项也可能已经是结论中的业务名词，不能沿用前一项的明确引用。
    const join = /^\s*[”」"'`]?\s*(?:、|以及|和|与|及|或|，|,)\s*/
    let result = ''
    let start = 0
    for (let i = 0; i < line.length; i++) {
      const bucket = phrases.get(folded[i])
      if (!bucket || (i && identifier.test(line[i - 1]) && identifier.test(line[i]))) continue
      const match = bucket.find((body) => {
        if (!folded.startsWith(body, i)) return false
        const next = line.charAt(i + body.length)
        if (identifier.test(body.at(-1)!) && identifier.test(next)) return false
        if (needsCitation.has(body)) {
          if (
            /[\p{Ps}\p{Pi}"'`]\s*$/u.test(line.slice(0, i)) &&
            /^\s*[\p{Pe}\p{Pf}"'`]/u.test(line.slice(i + body.length))
          ) return true
          const citation = starts.get(i)
          if (!citation) return false
          // “输出”等也可用于描述功能，避免遮盖“输出 Codex 调用次数”中的业务词。
          if (citation === 'ambiguous' && !/^\s*(?:$|[，,。.;；、!?！？])/.test(line.slice(i + body.length)))
            return false
        }
        // 评审原文会直接夹入无分隔符的诊断。标题、步骤和检查项等描述
        // 则保留仍在延续的中文词组，例如“已展示额度不足提示”。
        return review || !/^\p{Script=Han}+$/u.test(body) || !/\p{Script=Han}/u.test(next)
      })
      if (!match) continue
      result += line.slice(start, i) + omitted
      start = i + match.length
      const connector = starts.has(i) && join.exec(line.slice(start))
      if (connector) mark(start + connector[0].length, 'ambiguous')
      i = start - 1
    }
    return result + line.slice(start)
  }
  function redact(line: string, review: boolean) {
    if (evidence.has(fold(line.trim()))) return omitted
    return inline(line, review).replace(/([:：]\s*)([^，。；;]+)/g, (match, prefix, body) =>
      evidence.has(fold(body.trim())) ? prefix + omitted : match
    )
  }
  return (value?: string, source: 'text' | 'review' = 'text') => {
    if (!value) return missing
    // 围栏结束后继续处理正文。无围栏的日志或补丁可能跨越空行。
    const marker =
      /diff --git |@@ -\d|(?:测试输出|测试日志|补丁原文|补丁片段|stdout|stderr)[ \t]*[:：]|^[ \t]*(?:--- |\+\+\+ |TAP version |not ok \d|AssertionError|FAIL\s)/im
    let inBlock = false
    // 先隐藏完整路径，避免目录中的某个单词被替换后无法再识别快照。
    const safe = hidePaths(value)
      .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, omitted)
      .split(/\r?\n/)
      .map((line) => {
        if (/^\s*(?:评审结论|结论|建议|总结|下一步)\s*[:：]/.test(line)) inBlock = false
        if (inBlock) return ''
        // 已定位的证据或围栏结束本次引用，后文独立检查。
        const parts = redact(line, source === 'review').split(omitted)
        return parts.map((part, index) => {
          const match = marker.exec(part)
          if (!match) return part
          inBlock = index === parts.length - 1
          // 已替换的证据前只有说明和包裹符时，保留说明及成对标点。
          const rest = part.slice(match.index + match[0].length)
          if (!inBlock && /[:：]$/.test(match[0]) && /^[\s\p{Ps}\p{Pi}"'`*]*$/u.test(rest)) return part
          return part.slice(0, match.index) + (inBlock ? omitted : '')
        }).join(omitted)
      })
      .join('\n')
      .replace(/^[ \t]*[+-]\S.*$/gm, omitted)
    return safe.trim() || omitted
  }
}

function summary(clean: ReturnType<typeof reportText>, t?: TestEvidence) {
  if (!t) return missing
  const labels = { passed: '通过', code: '代码缺陷', environment: '环境故障', unknown: '无法判定' }
  const result = t.classification ? labels[t.classification] : verdict(t.ok)
  const command = t.command && clean(t.command)
  const witnessFailed = t.witness?.ok === false
  const stages = witnessFailed ? ['默认测试已通过', command, '固定反例未通过', result] : [result, command]
  return [
    ...stages,
    t.reason && clean(t.reason),
    '退出码 ' + (t.code ?? missing),
    t.elapsed == null ? '用时未记录' : (witnessFailed ? '总用时 ' : '') + t.elapsed + ' ms'
  ]
    .filter(Boolean)
    .join(' · ')
}
function changes(text: string) {
  if (typeof text !== 'string') return missing
  try {
    const { files, additions, deletions } = patchStats(text)
    if (text && !files) return '补丁无法解析'
    const names = parsePatch(text)
      .filter((f) => f.hunks.length || f.oldFileName === '/dev/null')
      .map(
        (f) =>
          (f.newFileName === '/dev/null' ? f.oldFileName : f.newFileName)?.replace(/^[ab]\//, '') ||
          missing
      )
    return [files + ' 个文件', '+' + additions, '-' + deletions, ...names].join(' · ')
  } catch {
    return '补丁无法解析'
  }
}

export function buildRunReport(item: Item): string {
  const p = item.project
  if (!p) throw new Error('仅本地项目可导出运行报告')
  const hidePaths = directoryFilter(p)
  const clean = reportText(item, hidePaths)
  const row = buildRunCenter([item], item.updated).groups[0].rows[0]
  const lines = [
    '# 运行报告 · ' + clean(item.spec.title),
    '',
    '- 项目目录：' + clean(p.config?.root),
    '- 状态：' + (runLabels[row.status] ?? missing) + ' · ' + row.stage,
    '- ' + callSummary(item),
    '- 创建时间：' + time(item.created),
    '- 最近更新：' + time(item.updated)
  ]
  if (row.wait) {
    const { reason, due } = row.wait
    lines.push('- 等待原因：' + (isWaitRecord(reason) ? reason : clean(reason)) + ' · 预计恢复 ' + time(due))
  }
  lines.push('', '## 目标', '', clean(item.spec.goal), '', '## 步骤与结果', '')
  const count = Math.max(item.plan?.length ?? 0, p.completed?.length ?? 0)
  if (!count) lines.push(missing)
  for (let n = 0; n < count; n++)
    lines.push(
      n +
        1 +
        '. ' +
        clean(item.plan?.[n]) +
        ' — ' +
        (p.completed?.[n] ? clean(p.completed[n]) : '结果未记录')
    )

  lines.push('', '## 测试基线', '')
  p.previousBaselines?.forEach((t, n) => lines.push('- 历史基线 ' + (n + 1) + '：' + summary(clean, t)))
  lines.push('- 原版测试：' + summary(clean, p.baseline), '', '## 各版验收', '')
  const results = item.results ?? []
  const tests = p.tests ?? []
  if (!results.length) lines.push('版本未记录')
  // 旧数据数量不匹配时，不推断测试与版本的对应关系。
  const paired = results.length === tests.length
  results.forEach((r, n) => {
    // 首项是独立复测，detail 存放原始输出。
    const [test, ...review] = r.checks ?? []
    const outcome = review.some((c) => c.ok === false)
      ? false
      : review.length && review.every((c) => c.ok === true)
        ? true
        : undefined
    lines.push(
      '### 第 ' + (n + 1) + ' 版 · ' + time(r.time),
      '',
      '- 变更：' + changes(r.text),
      '- 独立复测：' + (paired ? summary(clean, tests[n]) : verdict(test?.ok)),
      '- 独立评审：' + verdict(outcome)
    )
    for (const c of review)
      lines.push('  - ' + clean(c.label) + '（' + verdict(c.ok) + '）：' + clean(c.detail, 'review'))
    lines.push('')
  })
  if (!paired && tests.length) {
    lines.push('### 独立复测（版本对应关系未记录）', '')
    tests.forEach((t, n) => lines.push('- 第 ' + (n + 1) + ' 次：' + summary(clean, t)))
    lines.push('')
  }
  lines.push('## 关键事件时间线（UTC）', '')
  const events = [...(item.events ?? [])].sort((a, b) => a.at - b.at)
  if (!events.length) lines.push(missing)
  for (const e of events) {
    // 自动修复事件可能附带截断的测试日志。
    const message = e.message?.replace(/^(未通过验收，自动修复第 \d+ 次) · [\s\S]*/, '$1')
    lines.push('- ' + time(e.at) + ' · ' + (isWaitRecord(message) ? message : clean(message)))
  }
  return hidePaths(lines.join('\n') + '\n')
}
