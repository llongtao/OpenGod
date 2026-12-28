export function activityScore(last: number, sessions: number, agents: number, now: number): number {
  if (
    !Number.isFinite(last) ||
    !Number.isFinite(sessions) ||
    !Number.isFinite(agents) ||
    !Number.isFinite(now) ||
    last <= 0 ||
    sessions < 1 ||
    agents < 1
  ) {
    return 0
  }

  const dayMs = 86_400_000
  const age = last > now ? 0 : now - last

  let recency = 0
  if (age < dayMs) {
    recency = 60
  } else if (age < 7 * dayMs) {
    recency = 40
  } else if (age < 30 * dayMs) {
    recency = 20
  }

  const sessionScore = Math.min(24, Math.floor(Math.log2(Math.floor(sessions) + 1)) * 6)
  const agentScore = Math.min(12, (Math.floor(agents) - 1) * 6)

  return recency + sessionScore + agentScore
}
