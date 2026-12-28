import type { Item, Status } from '../server/domain.ts'
import type { TestEvidence } from '../server/project-types.ts'

export const runLabels = {
  running: '执行中',
  queued: '排队中',
  waiting: '等待恢复',
  decision: '待决策',
  attention: '需处理',
  passed: '已验收',
  paused: '已暂停',
  stopped: '已终止'
}
export type RunStatus = keyof typeof runLabels
export type RunFilter = { query?: string; status?: RunStatus | 'all' }
const categories: Record<Status, RunStatus> = {
  running: 'running',
  checking: 'running',
  queued: 'queued',
  decision: 'decision',
  blocked: 'attention',
  uncertain: 'attention',
  passed: 'passed',
  paused: 'paused',
  stopped: 'stopped'
}

function testLabel(test?: TestEvidence) {
  if (!test) return '暂无复测记录'
  const labels = { passed: '通过', environment: '环境故障', code: '代码缺陷', unknown: '无法判定' }
  if (test.classification) return labels[test.classification]
  return test.ok === true ? '通过' : test.ok === false ? '未通过（旧记录）' : '无法判定'
}

function waitInfo(item: Item, now: number) {
  if (item.status !== 'queued') return
  // 普通故障退避仅记录 due。派发后才清除已到期的等待。
  const due = item.wait?.due ?? item.due
  if (!Number.isFinite(due) || (!item.wait && !(due > 0))) return
  return {
    kind: item.wait?.kind ?? ('retry' as const),
    reason: item.wait?.reason || item.note || '等待重试',
    due,
    expired: due <= now,
    remainingMs: Math.max(0, due - now)
  }
}

// 派发早于启动代理。旧基线缺少分类时无法确认是否阻塞。
function callLimit(item: Item) {
  const p = item.project!
  const blocked = [...(p.previousBaselines ?? []), p.baseline].filter(
    t => t?.ok === false && (t.classification === 'environment' || t.classification === 'unknown')
  ).length
  const retests = item.events?.filter(e => e.message === '重新验证已保存的候选快照').length ?? 0
  return Math.max(0, (item.runs ?? 0) - blocked - retests)
}

export function callSummary(item: Item) {
  if (item.runs == null) return 'Codex 调用次数：未记录'
  const limit = callLimit(item)
  return '调度额度计入的 Codex 调用次数：' + item.runs + '（按派发计） · 实际调用' +
    (limit ? '最多 ' + limit + ' 次（准确次数未记录）' : ' 0 次')
}

function runRow(item: Item, now: number) {
  const project = item.project!
  const wait = waitInfo(item, now)
  const status: RunStatus = wait ? 'waiting' : categories[item.status]
  // 自创建起的自然耗时，含排队和等待。终态固定到最后更新时间。
  const end = status === 'passed' || status === 'stopped' ? item.updated : now
  const stages = { plan: '规划', work: '开发', review: '独立评审' }
  return {
    item,
    status,
    wait,
    updated: item.updated ?? item.created ?? 0,
    stage: stages[item.stage] ?? '阶段未知',
    completed: project.completed?.length ?? 0,
    total: item.plan?.length ?? 0,
    calls: callLimit(item),
    elapsedMs: Number.isFinite(end - item.created) ? Math.max(0, end - item.created) : null,
    latestTest: testLabel(project.tests?.at(-1))
  }
}
export type RunRow = ReturnType<typeof runRow>
type Group = { root: string; updated: number; rows: RunRow[] }

function searchText(value: string) {
  // Σ 在词尾会小写为 ς，子串搜索时与词中的 σ 等价。
  return value.toLowerCase().replaceAll('ς', 'σ')
}

export function buildRunCenter(items: readonly Item[], now: number, filter: RunFilter = {}) {
  const overview = {
    projects: 0,
    total: 0,
    running: 0,
    queued: 0,
    waiting: 0,
    decision: 0,
    attention: 0,
    passed: 0,
    paused: 0,
    stopped: 0
  }
  const roots = new Set<string>()
  const groups = new Map<string, Group>()
  const query = searchText(filter.query?.trim() ?? '')
  let resultCount = 0
  for (const item of items) {
    if (!item.project) continue
    const root = item.project.config?.root || '目录未记录'
    const row = runRow(item, now)
    roots.add(root)
    overview.total++
    overview[row.status]++
    if (filter.status && filter.status !== 'all' && filter.status !== row.status) continue
    if (query && !searchText(root).includes(query) && !searchText(item.spec.title).includes(query))
      continue
    resultCount++
    const group: Group = groups.get(root) ?? { root, updated: row.updated, rows: [] }
    group.updated = Math.max(group.updated, row.updated)
    group.rows.push(row)
    groups.set(root, group)
  }
  overview.projects = roots.size
  const recentFirst = (a: { updated: number }, b: { updated: number }) => b.updated - a.updated
  for (const group of groups.values()) group.rows.sort(recentFirst)
  return { overview, resultCount, groups: [...groups.values()].sort(recentFirst) }
}
