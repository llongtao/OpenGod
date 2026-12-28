import type { Item, Spec } from '../server/domain.ts'
export const ongoing = (i: Item) => ['queued', 'running', 'checking', 'uncertain'].includes(i.status)
export function buildSpec(form: FormData, manual: boolean) {
  const val = (k: string) => String(form.get(k) || '').trim()
  const goal = val('goal')
  const spec: Spec = {
    title: val('title') || goal.split('\n')[0].slice(0, 40),
    goal,
    criteria: val('checks')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  }
  if (manual) {
    const question = val('question')
    spec.choice = {
      question,
      options: ['a', 'b'].map((k) => {
        const label = val(k)
        return { label, impact: `针对「${question}」，按「${label}」推进并验收` }
      })
    }
  }
  return spec
}
export function workbench(items: Item[]) {
  const pending = items.filter((i) => i.status === 'decision')
  const done = items.filter((i) => i.status === 'passed')
  const active = items.filter(ongoing)
  const recent = [...items].sort((a, b) => b.updated - a.updated).slice(0, 7)
  const blocked = items.filter((i) => i.status === 'blocked')
  return { pending, done, active, recent, blocked }
}

type Discovery = ReturnType<import('../server/sense.ts').Sense['state']>

export function homeWorkbench(all: Item[], sense?: Partial<Discovery>) {
  const linked = new Set(sense?.linkedItemIds)
  // Older snapshots only expose associations on current signals and feedback.
  for (const row of [...(sense?.items ?? []), ...(sense?.feedback ?? [])])
    if (row.itemId) linked.add(row.itemId)
  const items = all.filter((i) => !linked.has(i.id))
  const events = items
    .flatMap((i) => i.events.map((e) => ({ ...e, i })))
    .sort((a, b) => b.at - a.at)
    .slice(0, 6)
  const renewals = sense?.enabled ? (sense.decisions ?? []) : []
  return { ...workbench(items), items, events, renewals }
}
