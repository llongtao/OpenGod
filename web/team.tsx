import React from 'react'
import type { TeamView } from '../server/team.ts'
export function TeamPanel({
  team,
  busy,
  send
}: {
  team: TeamView
  busy: boolean
  send: (path: string, body: unknown) => Promise<boolean>
}) {
  const active = team.providers.filter((p) => p.enabled)
  const codex = active.some((p) => p.id === 'codex')
  const toggle = (key: 'automatic' | 'metering', label: string, detail: string) => (
    <div className="teamLine">
      <div>
        <strong>{label}</strong>
        <p>{detail}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-label={label}
        aria-checked={team[key]}
        disabled={busy}
        onClick={() => send('team/settings', { name: key, on: !team[key] })}
      >
        {team[key] ? '已开启' : '已关闭'}
      </button>
    </div>
  )
  return (
    <section className="teamPanel" aria-label="额度与分工">
      <div className="teamLine">
        <h3>额度与分工</h3>
        <button disabled={busy || !active.length} onClick={() => send('team/refresh', {})}>
          {busy ? '请稍候…' : '刷新额度'}
        </button>
      </div>
      {toggle(
        'automatic',
        '自动分工',
        '开启后，新交代的文字目标可由下方已开启的 Agent 协作。关闭后仅使用 Codex。'
      )}
      {toggle('metering', '消耗统计', '本机累计调用次数与用量。关闭后停止记录，保留历史和事项进度。')}
      <div className="agentSummary" role="status">
        {!active.length
          ? '所有 Agent 已关闭，待办会保留。'
          : !team.automatic
            ? codex
              ? '自动分工已关闭，文字任务仅使用 Codex。'
              : '当前没有可派发的 Agent，请开启 Codex 或自动分工。'
            : active.length === 1
              ? '仅使用 ' + active[0].name + '，另开新会话复核。'
              : '已选 ' + active.map((p) => p.name).join('、') + '，写作和评审由不同 Agent 完成。'}
        {!codex && ' 依赖 Codex 的本地项目和通知事项将等待。'}
      </div>
      <div className="agentRows">
        {team.providers.map(({ id, name, enabled, status, balance, usage: u }) => (
          <div key={id}>
            <div className="agentName">
              <strong>{name}</strong>
              <small>
                {id === 'devin' ? '规划和清单' : id === 'gemini' ? '写作和演示稿' : '代码和验收'}
              </small>
            </div>
            <div>
              {!enabled ? (
                <small>已关闭 · 不再派发</small>
              ) : (
                <>
                  <span className={status?.ready ? 'available' : ''}>
                    {status?.detail ?? '尚未查询'}
                  </span>
                  {id === 'devin' && status?.ready && (
                    <small>
                      {balance
                        ? '日已用 ' + balance.daily + '% · 周已用 ' + balance.weekly + '%'
                        : '账户用量未提供'}
                    </small>
                  )}
                  {status && (
                    <small>
                      {new Date(balance?.at ?? status.at).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}{' '}
                      查询{!status.ready ? ' · 暂不分配' : ''}
                    </small>
                  )}
                </>
              )}
            </div>
            <div className="agentUsage">
              {u ? (
                <>
                  <strong>{u.calls} 次启动</strong>
                  <small>
                    {u.known ? u.total?.toLocaleString() + ' Token' : '用量未知'}
                    {u.known > 0 && u.calls > u.known ? ' · ' + (u.calls - u.known) + ' 次未知' : ''}
                  </small>
                  {!!u.known && (
                    <details>
                      <summary>明细</summary>
                      <small>
                        输入 {u.input?.toLocaleString()} · 输出 {u.output?.toLocaleString()}
                        <br />
                        缓存 {u.cached?.toLocaleString()} · 推理 {u.thinking?.toLocaleString()}
                      </small>
                    </details>
                  )}
                </>
              ) : (
                <small>暂无记录</small>
              )}
            </div>
            <button
              type="button"
              className="agentSwitch"
              role="switch"
              aria-label={name}
              aria-checked={enabled}
              disabled={busy}
              onClick={() => send('team/settings', { name: id, on: !enabled })}
            >
              {enabled ? '已开启' : '已关闭'}
            </button>
          </div>
        ))}
      </div>
      <p>
        关闭后不再派发新任务或查询额度，在途请求仍会完成。账户余额可能包含其他应用的消耗。统计仅覆盖
        OpenGod，缓存和推理可能已计入总数。Devin 只选免费模型，Gemini 禁用额外积分。
      </p>
    </section>
  )
}
