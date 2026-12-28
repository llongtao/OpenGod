import React from 'react'
import type { Attention } from '../server/attention.ts'
import type { Memory } from './dialogue.tsx'
export type FocusState = { tracks: ReturnType<Attention['list']>; notes: ReturnType<Attention['notes']> }
type Props = { busy: boolean; send: (path: string, body: unknown) => Promise<boolean> }
const fmt = (n: number) =>
  new Date(n).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
export function FocusCard({ w, busy, send }: { w: FocusState['tracks'][number] } & Props) {
  const change = (action: string) => send('focus', { id: w.id, rev: w.rev, action })
  return (
    <div className="followCard">
      <small>
        {
          { active: '持续关注中', pending: '等你确认公开检索', paused: '已暂停', ended: '已结束' }[
            w.state
          ]
        }{' '}
        · {w.query ? '公开网页' : '本机变化'}
      </small>
      <strong>{w.goal}</strong>
      {w.query && <p>公开检索词「{w.query}」</p>}
      <small>
        最短间隔 {w.minutes} 分钟{w.end ? ' · 至 ' + fmt(w.end) : ' · 无截止日期'}
        {w.last ? ' · 上次判断 ' + fmt(w.last) : ''}
      </small>
      {w.state === 'active' && <small>下次检查不早于 {fmt(w.due)}</small>}
      {w.failure && <p>{w.failure}</p>}
      {w.state === 'pending' && (
        <p>仅将主题和公开检索词交给 Codex，不附加聊天或记忆。周期检查会使用模型额度。</p>
      )}
      <div>
        {w.state === 'pending' && (
          <button disabled={busy} onClick={() => change('activate')}>
            同意持续检索
          </button>
        )}
        {w.state === 'active' && (
          <button disabled={busy} onClick={() => change('pause')}>
            暂停关注
          </button>
        )}
        {w.state === 'paused' && (
          <button disabled={busy} onClick={() => change('resume')}>
            恢复关注
          </button>
        )}
        <button className="link" disabled={busy} onClick={() => change('stop')}>
          {w.state === 'ended' ? '移除' : '取消关注'}
        </button>
      </div>
    </div>
  )
}
export function FollowPanel({ state, memory, ...props }: { state: FocusState; memory: Memory } & Props) {
  return (
    <div className="followPanel">
      <p>
        这里显示当前对话的关注和反思。可以直接在聊天里调整。仅在电脑与服务运行时检查，后台判断会使用模型额度。
      </p>
      <label>
        <input
          type="checkbox"
          checked={memory.initiative}
          disabled={props.busy || !memory.enabled}
          onChange={(e) => props.send('memory', { action: 'initiative', on: e.target.checked })}
        />{' '}
        主动跟进与反思
      </label>
      {!memory.enabled && <p>长期记忆已停用，后台关注暂停。</p>}
      <h3>持续关注 · {state.tracks.length}</h3>
      {state.tracks.map((w) => (
        <FocusCard key={w.id} w={w} {...props} />
      ))}
      <h3>记忆反思 · {state.notes.length}</h3>
      <p>空闲时整理有变化的记忆，原话和已保存的事实保持不变。推断可能有误，可随时移除。</p>
      {state.notes.map((n) => (
        <div className="followCard" key={n.id}>
          <small>
            {
              { pattern: '可能的偏好', goal: '可能的目标', conflict: '待核对的变化' }[
                n.kind as 'goal' | 'pattern' | 'conflict'
              ]
            }{' '}
            · {fmt(n.at)} · 模型自评 {Math.round(n.confidence * 100)}%
          </small>
          <strong>{n.text}</strong>
          <details>
            <summary>查看依据</summary>
            {n.refs.map((r) => (
              <p key={r.id}>{memory.preferences.find((p) => p.id === r.id)?.text}</p>
            ))}
          </details>
          <button
            className="link"
            disabled={props.busy}
            onClick={() => props.send('insights/dismiss', { id: n.id })}
          >
            移除推断
          </button>
        </div>
      ))}
    </div>
  )
}
