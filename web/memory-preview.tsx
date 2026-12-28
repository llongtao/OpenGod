import React, { useEffect, useState } from 'react'
import { ArrowRight, Check, BookHeart } from 'lucide-react'
import type { Memory } from './dialogue.tsx'
import type { memoryChoices } from '../server/memory-import.ts'

type Preview = ReturnType<typeof memoryChoices>

export function PreviewButton({
  agents,
  open,
  disabled
}: {
  agents?: string[]
  open: () => void
  disabled: boolean
}) {
  return (
    <button className="previewButton" type="button" onClick={open} disabled={disabled}>
      <BookHeart size={16} />
      预览 {agents?.length ? agents.join('、') : '本机 Agent'} 记忆
      <ArrowRight size={15} />
    </button>
  )
}

export function MemoryPreview({
  memory,
  request,
  send,
  close,
  busy,
  automatic
}: {
  memory: Memory
  request: (path: string, body: unknown) => Promise<Preview>
  send: (path: string, body: unknown) => Promise<boolean>
  close: () => void
  busy: boolean
  automatic: boolean
}) {
  const [data, show] = useState<Preview>()
  const [ids, select] = useState<string[]>([])
  const [error, report] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    if (!memory.enabled) return
    let active = true
    request('memory/preview', {})
      .then((result) => {
        if (active) show(result)
      })
      .catch((err) => {
        if (active) report(err.message)
      })
    return () => {
      active = false
    }
  }, [request, memory.enabled, revision])
  if (!memory.enabled) return <p>长期记忆已停用。</p>
  const stale = data && (data.scope === '手动协作') !== automatic
  if (stale || error)
    return (
      <div className="known">
        <p role="alert">{error || '分工设置已变化，请重新选择。'}</p>
        <button
          onClick={() => {
            report('')
            select([])
            show(undefined)
            refresh(revision + 1)
          }}
        >
          重新预览
        </button>
      </div>
    )
  if (!data) return <p role="status">正在本机查找个人记忆…</p>
  if (!data.candidates.length || data.limit <= 0)
    return (
      <div className="known">
        <p>
          {data.limit <= 0
            ? '当前范围的记忆已满。你可以在「记忆」里先移除旧内容。'
            : '没有找到新的可用记忆。我只看 Codex 和 Gemini 的个人简介与偏好，会略过已记住或可能敏感的内容。'}
        </p>
        <button onClick={close}>回到对话</button>
      </div>
    )
  return (
    <div className="known memoryPreview">
      <p>挑几件想让我知道的事。预览只在本机进行，不调用模型，也不改动原文件。</p>
      <div className="memoryList">
        {data.candidates.map(({ id, agent, text }) => {
          const checked = ids.includes(id)
          return (
            <label key={id} className={checked ? 'picked' : ''}>
              <input
                type="checkbox"
                checked={checked}
                disabled={busy || (!checked && ids.length >= data.limit)}
                onChange={() => select(checked ? ids.filter((k) => k !== id) : [...ids, id])}
              />
              <span>
                {text}
                <small>{agent}</small>
              </span>
            </label>
          )
        })}
      </div>
      <p>
        选中的内容会保存在本机，
        {automatic
          ? '用于协作对话，可能交给已启用的 Codex、Devin 或 Gemini 处理。'
          : '仅用于交给 Codex 的私人对话。'}
        请跳过敏感内容。你随时可以修改或遗忘。
      </p>
      <div className="row">
        <small>最多选 {data.limit} 条</small>
        <button className="link" disabled={busy} onClick={close}>
          先不带入
        </button>
        <button
          className="primary"
          disabled={busy || !ids.length}
          onClick={async () => {
            if (await send('memory/import', { scope: data.scope, ids })) close()
            else report('没能保存所选记忆，请重新预览。')
          }}
        >
          <Check size={15} />
          记住选中的 {ids.length} 条
        </button>
      </div>
    </div>
  )
}
