import React, { useState } from 'react'
import { inferProject, type Activity } from './activity.tsx'
import { messageSpec } from './dialogue.tsx'
import { summarizeLog } from './diagnosis.ts'

export function Investigate({
  activity,
  initial,
  request,
  send,
  busy
}: {
  activity?: Activity
  initial: string
  request: (path: string, body: unknown) => Promise<{ excerpts: string[] }>
  send: (path: string, body: unknown) => Promise<boolean>
  busy: boolean
}) {
  const [goal, edit] = useState(initial)
  const rows = activity?.enabled ? activity.rows.filter((r) => r.sources.includes('Codex')) : []
  const [id, choose] = useState(
    () => rows.find((r) => r.root === inferProject(activity, initial))?.id ?? ''
  )
  const [source, grant] = useState(false)
  const [history, show] = useState<string[]>()
  const [selected, select] = useState<string[]>([])
  const [raw, log] = useState('')
  const [filter, narrow] = useState('')
  const [error, report] = useState('')
  const [loading, wait] = useState(false)
  const row = rows.find((r) => r.id === id)
  const stats = raw && summarizeLog(raw, filter)
  const evidence = [
    stats && '日志统计（按行首次匹配）：' + stats,
    row && selected.length ? '历史发言（仅供参考）：' + JSON.stringify(selected) : ''
  ]
    .filter(Boolean)
    .join('\n')
  const text = goal.trim() + '\n\n' + evidence
  return (
    <div className="known investigate">
      <textarea
        aria-label="排查问题"
        rows={3}
        value={goal}
        onChange={(e) => edit(e.target.value)}
        placeholder="想查什么？"
      />
      <strong>网络日志</strong>
      <p>选取 5 MB 以内的文本日志。原文留在此页面，只提交统计数字和错误类型。</p>
      <input
        type="file"
        aria-label="选择日志"
        disabled={loading}
        onChange={async (e) => {
          const f = e.target.files?.[0]
          log('')
          report('')
          if (!f) return
          if (f.size > 5000000) return report('文件过大，请选取故障时段的日志')
          wait(true)
          try {
            const s = await f.text()
            if (!s.trim() || s.includes('\0')) return report('需要非空文本日志')
            log(s)
          } catch {
            report('日志无法读取')
          } finally {
            wait(false)
          }
        }}
      />
      {raw && (
        <input
          type="text"
          placeholder="可按域名或关键字筛选"
          aria-label="筛选日志"
          value={filter}
          onChange={(e) => narrow(e.target.value)}
        />
      )}
      {rows.length > 0 && (
        <>
          <strong>项目历史</strong>
          <select
            aria-label="排查项目"
            disabled={loading}
            value={row?.id ?? ''}
            onChange={(e) => {
              grant(false)
              choose(e.target.value)
              show(undefined)
              select([])
            }}
          >
            <option value="">选择项目</option>
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.root}
              </option>
            ))}
          </select>
          {row && (
            <label>
              <input type="checkbox" checked={source} onChange={(e) => grant(e.target.checked)} />
              允许 Codex 在该项目的隔离副本内只读检索源码，相关内容可能交给 Codex。仅授权本次版本。
            </label>
          )}
          <button
            disabled={!row || loading}
            onClick={async () => {
              wait(true)
              report('')
              select([])
              show(undefined)
              try {
                show((await request('projects/history', { id })).excerpts.reverse())
              } catch (e) {
                report((e as Error).message)
              } finally {
                wait(false)
              }
            }}
          >
            查看近期 Codex 发言
          </button>
          {row && history && (
            <div className="memoryList">
              {!history.length && <p>没有可用发言</p>}
              {history.map((s) => (
                <label key={s}>
                  <input
                    type="checkbox"
                    checked={selected.includes(s)}
                    onChange={(e) =>
                      select(e.target.checked ? [...selected, s] : selected.filter((x) => x !== s))
                    }
                  />
                  {s}
                </label>
              ))}
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {evidence && <pre>{evidence}</pre>}
      <p>
        问题和以上选中资料会存入本机对话，只交给 Codex
        分析，可能消耗额度。请先核对敏感信息。不连接远程主机，不修改项目。
      </p>
      {text.length > 12000 && <p>内容过长，请减少选中发言</p>}
      <button
        className="primary"
        disabled={
          busy || loading || !goal.trim() || (!evidence && !(row && source)) || text.length > 12000
        }
        onClick={() =>
          send('dialogue', {
            request: crypto.randomUUID(),
            mode: 'inspect',
            inspectProject: source ? row?.id : undefined,
            spec: messageSpec(text)
          })
        }
      >
        交给 Codex 分析
      </button>
    </div>
  )
}
