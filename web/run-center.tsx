import React, { useState } from 'react'
import { ChevronRight, FolderOpen, Search } from 'lucide-react'
import type { Item } from '../server/domain.ts'
import { buildRunCenter, callSummary, runLabels, type RunStatus } from './run-center.ts'

function duration(ms: number | null) {
  if (ms === null) return '未记录'
  const seconds = Math.ceil(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return (hours ? hours + '小时' : '') + (hours || minutes ? minutes + '分' : '') + (seconds % 60) + '秒'
}

const statuses = Object.keys(runLabels) as RunStatus[]

export function RunCenter({ items, open }: { items: Item[]; open: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<RunStatus | 'all'>('all')
  const { overview, groups, resultCount } = buildRunCenter(items, Date.now(), { query, status })
  return (
    <div className="runCenter">
      <h1>运行中心</h1>
      <p>
        本地项目 {overview.projects} 个 · 事项总数 {overview.total}
      </p>
      <div className="runFilters" role="group" aria-label="按状态筛选">
        <button aria-pressed={status === 'all'} onClick={() => setStatus('all')}>
          全部状态
        </button>
        {statuses.map((key) => (
          <button key={key} aria-pressed={status === key} onClick={() => setStatus(key)}>
            {runLabels[key]} <strong>{overview[key]}</strong>
          </button>
        ))}
      </div>
      <div className="runSearch">
        <label className="search">
          <Search size={16} />
          <input
            aria-label="搜索标题或项目路径"
            placeholder="搜索标题或项目路径"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <small role="status">
          {groups.length} 个项目 · {resultCount} 条事项
        </small>
      </div>
      {!resultCount && (
        <div className="empty">
          <FolderOpen />
          {overview.total ? '没有符合筛选条件的事项' : '暂无本地项目事项'}
        </div>
      )}
      {groups.map((group) => (
        <div key={group.root}>
          <h2>
            <FolderOpen /> <span>{group.root}</span> <small>{group.rows.length}</small>
          </h2>
          <div className="list">
            {group.rows.map((row) => (
              <button className="item" key={row.item.id} onClick={() => open(row.item.id)}>
                <span className="grow">
                  <strong>{row.item.spec.title}</strong>
                  <small>
                    {row.stage} · 已完成 {row.completed}/{row.total || '待定'} 步 · {callSummary(row.item)}
                    {' '}· 累计用时 {duration(row.elapsedMs)} · 最近复测：{row.latestTest}
                  </small>
                  {row.wait && (
                    <small className="runWait">
                      {row.wait.reason}
                      <br />
                      预计恢复 {new Date(row.wait.due).toLocaleString('zh-CN', { hour12: false })}
                      {' · '}
                      {row.wait.expired ? '已到期，等待派发' : '剩余 ' + duration(row.wait.remainingMs)}
                    </small>
                  )}
                </span>
                <span className={'badge ' + (row.status === 'attention' ? 'blocked' : row.status)}>
                  {runLabels[row.status]}
                </span>
                <ChevronRight className="chev" size={16} />
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
