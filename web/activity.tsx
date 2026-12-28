import type { Item } from '../server/domain.ts'
import React from 'react'
import type { ActiveProject } from '../server/projects.ts'
export type Activity = {
  enabled: boolean
  available: boolean
  scanning: boolean
  reads?: Record<string,number>
  rows: ActiveProject[]
  candidate?: string
}
type Props = { busy: boolean; send: (path: string, body: unknown) => Promise<boolean> }

export function ProjectSuggestion({ row, busy, send }: { row: ActiveProject } & Props) {
  return (
    <details className="projectSuggestion">
      <summary>
        最近在做 <strong>{row.name}</strong> · {row.sessions} 段会话 · 让 OpenGod 查找问题
      </summary>
      <p>
        {row.sources.join('、')} 近期在这里工作。我可以
        {row.sources.includes('Codex') ? '用同项目的 Codex 发言和源码' : '用项目源码'}
        查找会导致损失或遗漏的问题。
      </p>
      <code>{row.root}</code>
      <p>仅授权这个项目。使用 Codex 额度，独立复现、测试和评审通过后自动写回本地。</p>
      <div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => send('projects/allow', { id: row.id, repeat: false })}
        >
          允许本次修复
        </button>
        <button
          className="link"
          disabled={busy}
          onClick={() => send('projects/allow', { id: row.id, repeat: true })}
        >
          以后有变更也自动修复
        </button>
      </div>
    </details>
  )
}

export function ProjectActivity({
  activity,
  busy,
  send,
  ready
}: Props & { activity: Activity; ready: boolean }) {
  const { available, enabled, rows, candidate, scanning } = activity
  const first = rows.find((r) => r.id === candidate)
  return (
    <div className="projectActivity">
      <label className="toggle">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy || !available}
          onChange={(e) => send('projects/enable', { enabled: e.target.checked })}
        />
        从 Agent 历史发现项目
      </label>
      <p>
        {!available
          ? '需要开启长期记忆和主动跟进，并在 Mac 上使用。'
          : '本机按最近 90 天的活跃时间、会话数和 Agent 数排序。发现项目只读取目录和会话元数据，不会自动授权。关闭后清空列表，已授权的巡检请在下方停止。'}
      </p>
      {enabled && scanning && !rows.length && <p>正在识别本机项目…</p>}
      {enabled && first && <ProjectSuggestion row={first} busy={busy || !ready} send={send} />}
      {enabled && rows.length > 0 && (
        <details>
          <summary>已发现 {rows.length} 个项目</summary>
          {rows.map((r) => (
            <div key={r.id}>
              <b>{r.name}</b> · {r.sources.join('、')} · {r.sessions} 段会话 ·{' '}
              {new Date(r.last).toLocaleDateString()}
              <br />
              <code>{r.root}</code>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

// Ambiguous names, including two worktrees with the same basename, require a choice.
export function inferProject(activity?: Activity, draft = '') {
  if (!activity?.enabled) return
  if (!draft.trim()) return activity.rows.find((r) => r.id === activity.candidate)?.root
  const matches = activity.rows.filter((r) => {
    const escaped = r.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return (
      r.name.length >= 2 &&
      new RegExp('(?:^|[^a-z0-9_.-])' + escaped + '(?=$|[^a-z0-9_.-])', 'i').test(draft)
    )
  })
  return matches.length === 1 ? matches[0].root : undefined
}

export function CompletedRepair({ item, open }: { item: Item; open: (id: string) => void }) {
  const project = item.project!
  const batch = project.discovery?.witness?.startsWith('[')
  const titles = batch ? item.spec.criteria.map((c) => c.split('：满足预期、')[0]) : [item.spec.title]
  return (
    <div className="projectRepair">
      <strong>{project.config.root.split('/').at(-1)} · 已验收并写回</strong>
      <ul>
        {titles.map((title) => (
          <li key={title}>{title}</li>
        ))}
      </ul>
      <button className="link" onClick={() => open(item.id)}>
        查看修复和验收记录
      </button>
    </div>
  )
}
