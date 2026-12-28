import React, { useState } from 'react'
import { ProjectInput } from './project.tsx'
import type { Patrol } from '../server/patrol.ts'
import type { Item, Status } from '../server/domain.ts'
import type { Selection } from '../server/project-types.ts'

export type PatrolList = ReturnType<Patrol['list']>
const states = {
  queued: '排队中',
  checking: '检查中',
  tracking: '已立项',
  clean: '正常',
  unverified: '未证实',
  blocked: '检查异常',
  passed: '已验收',
  stopped: '已停止'
}
const options = {
  audit: '只读 Codex 源码巡检',
  apply: '验收后自动写回',
  repeat: '持续巡检变更'
}
const defaults = { audit: false, history: false, apply: false, repeat: false }

type Props = {
  activity?: React.ReactNode
  records: PatrolList
  items: Item[]
  labels: Record<Status, string>
  request: (path: string, body: unknown) => Promise<any>
  send: (path: string, body: unknown) => Promise<boolean>
  busy: boolean
  open: (id: string) => void
}

export function PatrolCenter({ activity, records, items, labels, request, send, busy, open }: Props) {
  const [project, select] = useState<Selection>()
  const [flags, setFlags] = useState(defaults)
  const [chain, setChain] = useState(false)
  const eligible = flags.repeat && flags.audit && flags.apply
  const [generation, reset] = useState(0)
  const byId = new Map(items.map((i) => [i.id, i]))
  const duplicate = records.some((p) => p.active && p.root === project?.root)

  function change(value?: Selection) {
    select(value)
    setFlags(defaults)
    setChain(false)
  }
  async function start() {
    if (!project?.command || duplicate || busy) return
    const { root, fingerprint } = project
    if (
      await send('patrol/start', { root, fingerprint, ...flags, ...(eligible && chain && { chain }) })
    ) {
      change()
      reset((n) => n + 1)
    }
  }

  return (
    <div className="patrol">
      <h1>自主巡检</h1>
      <p>
        在独立副本运行默认测试。问题在两份副本上复现后，每轮自动创建至多一个事项，交由工作台推进至验收。
      </p>
      {activity}
      <fieldset disabled={busy}>
        <ProjectInput key={generation} patrol request={request} value={project} change={change} />
        {duplicate && <p role="alert">该目录已有活动巡检，请查看下方记录。</p>}
        {(Object.keys(options) as (keyof typeof options)[]).map((key) => (
          <label className="toggle" key={key}>
            <input
              type="checkbox"
              name={key}
              checked={flags[key]}
              disabled={!project?.command || duplicate}
              onChange={(e) => {
                setFlags({
                  ...flags,
                  [key]: e.target.checked,
                  ...(key === 'audit' && !e.target.checked ? { history: false } : {})
                })
                setChain(false)
              }}
            />
            {options[key]}
          </label>
        ))}
        {flags.audit && (
          <>
            <label className="toggle">
              <input
                type="checkbox"
                name="history"
                checked={flags.history}
                onChange={(e) => setFlags({ ...flags, history: e.target.checked })}
              />
              结合这个项目的 Codex 历史找问题
            </label>
            <small>
              每次源码巡检只把该目录近期的用户发言交给
              Codex，提炼项目偏好并核对当前代码。旧指令不会被直接执行。
            </small>
          </>
        )}
        {eligible && (
          <label className="toggle">
            <input
              name="chain"
              type="checkbox"
              checked={chain}
              onChange={(e) => setChain(e.target.checked)}
            />
            写回后继续巡检，每次外部变更最多连续 3 轮
          </label>
        )}
        <p>源码巡检只为常见流程里的实质损失立项。没有可靠反例就等待下一次变更。</p>
        <p>
          仅授权已识别的真实目录和分支。默认巡检一次，验收后保留副本和补丁。开启自动写回会修改原项目。
        </p>
        <p>
          默认测试通过后才执行已勾选的源码巡检。源码巡检和立项后的自动推进会消耗 Codex 额度。持续模式每
          60 秒检查一次内容摘要，仅巡检新版本。
        </p>
        <button className="primary" disabled={!project?.command || duplicate || busy} onClick={start}>
          启动巡检
        </button>
      </fieldset>
      <h2>巡检记录</h2>
      <p>停止巡检会取消未完成的检查，已创建的事项仍由工作台管理。</p>
      {!records.length && <div className="empty">暂无巡检记录</div>}
      {records.map((p) => (
        <article className="decisionCard" key={p.id}>
          <div className="row">
            <strong>
              {p.status === 'stopped' && p.active ? '事项已终止' : states[p.status]}
              {' · '}
              {p.repeat ? '持续巡检' : '单次巡检'}
              {p.active && p.repeat ? '中' : ''}
            </strong>
            {p.active && (
              <button disabled={busy} onClick={() => send('patrol/stop', { id: p.id })}>
                停止巡检
              </button>
            )}
          </div>
          <h3>
            {p.root} · {p.branch}
          </h3>
          {p.chain && (
            <p>
              连续巡检 · 第 {p.round || 1} / 3 轮 · 累计立项 {p.links.length} 件
            </p>
          )}
          <small>
            {new Date(p.updated).toLocaleString('zh-CN')} 更新 ·{' '}
            {p.source === 'audit'
              ? 'Codex 源码巡检'
              : p.source === 'suite' || !p.audit
                ? '默认测试'
                : '默认测试 + 源码巡检'}{' '}
            · {p.apply ? '验收后自动写回' : '仅保留副本'}
          </small>
          <p>{p.note}</p>
          {p.history && p.learning && (
            <details>
              <summary>
                参考了 {p.learning.sessions} 段 Codex 对话 · {p.learning.messages} 条发言
              </summary>
              {p.learning.priorities.map((v) => (
                <p key={v}>{v}</p>
              ))}
            </details>
          )}
          {p.links.map((id) => {
            const item = byId.get(id)
            return (
              item && (
                <button key={id} className="link" onClick={() => open(id)}>
                  打开关联事项 · {item.spec.title} · {labels[item.status]}
                </button>
              )
            )
          })}
        </article>
      ))}
    </div>
  )
}
