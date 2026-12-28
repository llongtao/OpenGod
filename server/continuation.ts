// Scheduling extension. Only the host engine owns state transitions.
import type { Item, Wait } from './domain.ts'

const minute = 60_000

export function windowWait(item: Readonly<Item>, starts: number[], now: number): Wait | undefined {
  const pace = item.project?.config.pace
  if (!pace || starts.length < pace.calls) return
  // Once the Nth most recent start expires, fewer than N remain in the window.
  const due = starts[starts.length - pace.calls] + pace.minutes * minute
  if (due > now) {
    return { kind: 'quota', due, reason: `项目节流：每 ${pace.minutes} 分钟最多 ${pace.calls} 次` }
  }
}

export function retryWait(item: Readonly<Item>, message: string, now: number): Wait | undefined {
  if (item.project?.config.continuous !== true) return
  if (message !== 'Codex 额度不足' && message !== 'Codex 请求限流') return
  const minutes = message === 'Codex 额度不足' ? 60 : 5
  return { kind: 'provider', due: now + minutes * minute, reason: message }
}

// Only independently observed Node test summaries count here. A retest of
// the same artifact, an invalid work tree or an unrecognized log never qualifies.
function expandedCoverage(item: Readonly<Item>) {
  const tests = item.project!.tests
  const previous = item.results.at(-2)
  const latest = item.results.at(-1)
  if (!previous || !latest || latest.sha === previous.sha || tests.length !== item.results.length)
    return false
  const failed = latest.checks.slice(1).filter((c) => !c.ok)
  if (!failed.length || item.feedback !== failed.map((c) => c.label + ' · ' + c.detail).join('\n'))
    return false
  const counts = tests.slice(-2).map((test) => {
    if (!test.ok || test.code !== 0 || test.classification !== 'passed') return 0
    const matches = [...test.output.matchAll(/^[#ℹ]\s+pass (\d+)\s*$/gm)]
    return matches.length === 1 ? Number(matches[0][1]) : 0
  })
  return counts[0] > 0 && counts[1] > counts[0]
}

export function repairWait(item: Readonly<Item>, now: number): Wait | undefined {
  if (item.project?.config.continuous !== true || item.repairs < 3) return
  const progress = item.repairs > 3 && expandedCoverage(item)
  const minutes = progress ? 5 : Math.min(60, 5 * 2 ** (item.repairs - 3))
  return {
    kind: 'repair',
    due: now + minutes * minute,
    reason: progress ? '新版本通过用例增加，等待自动返工' : `连续 ${item.repairs} 次验收未通过，等待自动返工`
  }
}
