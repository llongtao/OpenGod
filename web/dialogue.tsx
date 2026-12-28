import React, { useEffect, useRef, useState } from 'react'
import {Answer} from './answer.tsx'
import type { Concern } from '../server/concerns.ts'
import type { Item } from '../server/domain.ts'
import type { Preference } from '../server/dialogue.ts'
import { buildSpec } from './workbench.ts'
import { PreviewButton } from './memory-preview.tsx'
import './dialogue.css'

export type Memory = { agents?: string[]; projects?:import('../server/project-history.ts').ProjectProfile[]; enabled: boolean; initiative: boolean; preferences: Preference[] }
type Send = (path: string, body: unknown) => Promise<boolean>
export function messageSpec(goal: string) {
  const form = new FormData()
  form.set('goal', goal)
  return buildSpec(form, false)
}
export function submitWithEnter(e: React.KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
    e.preventDefault()
    e.currentTarget.form?.requestSubmit()
  }
}
export function Memories({
  memory,
  send,
  busy,
  initial,
  preview,
  close
}: {
  memory: Memory
  send: Send
  busy: boolean
  initial: string
  preview: () => void
  close: () => void
}) {
  const [text, edit] = useState(initial)
  const [id, setId] = useState<string>()
  function reset() {
    edit('')
    setId(undefined)
  }
  return (
    <div className="known">
      <div className="row">
        <strong>我所了解的你</strong>
        <button className="link" onClick={close}>
          回到对话
        </button>
      </div>
      <p>对话模型会结合最近 8 轮交流理解你。新的说法可以纠正旧记忆，展开原话能看到我为什么这样理解。</p>
      <label>
        <input
          type="checkbox"
          checked={memory.enabled}
          disabled={busy}
          onChange={() => send('memory', { action: 'use', on: !memory.enabled })}
        />{' '}
        自动学习并使用长期记忆
      </label>
      <label>
        <input
          type="checkbox"
          checked={memory.initiative}
          disabled={busy || !memory.enabled}
          onChange={() => send('memory', { action: 'initiative', on: !memory.initiative })}
        />{' '}
        发现值得推进的事时，主动准备文字成果
      </label>
      <p>
        相关记忆会交给处理本轮的
        Agent。主动准备开启时，还会提供权限状态和等待数量，不包含通知正文。出现新的阻碍时可在后台调用模型检查，消耗已有额度。遗忘只移除记忆，保留聊天记录。
      </p>
      {memory.enabled && <PreviewButton agents={memory.agents} open={preview} disabled={busy} />}
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            text.trim() &&
            (await send('memory', { action: 'save', id: id ?? crypto.randomUUID(), text }))
          )
            reset()
        }}
      >
        <textarea
          aria-label="长期记忆"
          placeholder="例如，我想把每周日留给家人"
          autoFocus
          rows={2}
          value={text}
          disabled={busy}
          maxLength={160}
          onChange={(e) => edit(e.target.value)}
        />
        <div className="row">
          <small>{memory.preferences.length} {memory.projects?.length?'条对话记忆':'条记忆'}</small>
          {id && (
            <button type="button" onClick={reset}>
              取消
            </button>
          )}
          <button className="primary" disabled={busy || !text.trim()}>
            {id ? '更新记忆' : '手动添加'}
          </button>
        </div>
      </form>
      {memory.projects?.map(project=><details key={project.id} className="basis">
        <summary>{project.name} · {project.branch} · 仅本项目 Codex</summary>
        <small>从 {project.sessions} 段对话的 {project.messages} 条发言中提炼，仅在这个目录和分支里使用。</small>
        {project.priorities.map(text=><p key={text}>{text}</p>)}
        <button className="link" disabled={busy} onClick={()=>send('memory/forget-project',{id:project.id})}>遗忘这组偏好并停止关联的历史巡检</button>
      </details>)}
      {memory.preferences.map((p) => (
        <div className="row fact" key={p.id}>
          <span>
            {p.text}
            <small>
              {p.muted ? '已停用 · ' : ''}
              {p.topic
                ? (p.importedFrom
                    ? '来自 ' + p.importedFrom + (p.changes ? ' · 已修正 ' + p.changes + ' 次' : '')
                    : p.changes
                    ? '已修正 ' + p.changes + ' 次'
                    : p.quote
                      ? '模型从对话中提炼'
                      : '从对话中记住') +
                  ' · ' +
                  new Date(p.updated!).toLocaleDateString('zh-CN') +
                  (p.origin === '手动交代' ? ' · 仅 Codex' : ' · 协作对话')
                : '手动保存'}
            </small>
            {p.quote && (
              <details className="basis">
                <summary>查看原话</summary>「{p.quote}」
              </details>
            )}
          </span>
          <button
            className="link"
            disabled={busy}
            onClick={() => {
              setId(p.id)
              edit(p.text)
            }}
          >
            修改
          </button>
          <button
            className="link"
            disabled={busy}
            onClick={async () => {
              if ((await send('memory', { action: 'forget', id: p.id })) && p.id === id) reset()
            }}
          >
            遗忘
          </button>
        </div>
      ))}
    </div>
  )
}
type Render = (i: Item) => React.ReactNode
type Props = {
  turns: Item[]
  memory: Memory
  busy: boolean
  send: Send
  concerns: Concern[]
  decision: Render
  detail: Render
  usage: Render
  badge: Render
  projectUpdate?: React.ReactNode
  children: React.ReactNode
}
function ReturnVisit({
  i,
  concern,
  send,
  busy
}: {
  i: Item
  concern?: Concern
  send: Send
  busy: boolean
}) {
  const due = concern && concern.due <= Date.now()
  const revisit = (days: 1 | 7) => send('dialogue/revisit', { id: i.id, days })
  const respond = (action: string) =>
    concern && send('concerns/act', { action, id: concern.id, rev: concern.rev })
  if (concern?.done) return <small>你已确认办妥</small>
  return concern ? (
    <div className="revisit">
      <strong>
        {due
          ? '按约定来问问你，这个愿望有进展了吗？'
          : '下次聊这件事 · ' +
            new Date(concern.due).toLocaleString('zh-CN', {
              month: 'long',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false
            })}
      </strong>
      {due && (
        <button disabled={busy} onClick={() => respond('done')}>
          办妥了
        </button>
      )}
      {due && (
        <button disabled={busy} onClick={() => respond('later')}>
          一小时后再问
        </button>
      )}
      <button className="link" disabled={busy} onClick={() => respond('forget')}>
        取消回访
      </button>
    </div>
  ) : (
    i.status === 'passed' && i.thread!.mode === 'task' && (
      <div className="revisit">
        <strong>到时再问问你进展？</strong>
        <button disabled={busy} onClick={() => revisit(1)}>
          明晚 19 点
        </button>
        <button disabled={busy} onClick={() => revisit(7)}>
          一周后 19 点
        </button>
      </div>
    )
  )
}
export function Conversation({
  turns,
  send,
  decision,
  badge,
  usage,
  detail,
  busy,
  memory,
  concerns,
  projectUpdate,
  children
}: Props) {
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [count, limit] = useState(36)
  const last = turns.at(-1)
  const lastTask = turns.findLast((i) => i.thread?.mode === 'task')
  const recent = turns.slice(-count)
  const update = recent.map((i) => i.id + i.status).join()
  useEffect(() => {
    const node = log.current
    if (node && follow.current) {
      node.scrollTop = node.scrollHeight
      const latest=node.querySelector<HTMLElement>('.turn:last-of-type')
      if(last?.status==='passed'&&latest?.id==='turn-'+last.id&&latest.offsetHeight>node.clientHeight)
        node.scrollTop+=latest.getBoundingClientRect().top-node.getBoundingClientRect().top-16
    }
  }, [update])
  useEffect(() => {
    const node = log.current
    if (node) {
      follow.current = true
      node.scrollTop = node.scrollHeight
    }
  }, [last?.id])
  return (
    <div
      ref={log}
      role="log"
      className="talkHistory"
      aria-label="对话内容"
      onScroll={(e) => {
        const node = e.currentTarget
        follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 120
      }}
    >
      <div className="stream">
        {children}
        {turns.length > count && (
          <button
            className="link"
            onClick={() => {
              follow.current = false
              limit(count + 36)
            }}
          >
            查看更早的消息
          </button>
        )}
        {recent.map((i) => {
          if(i.thread?.waiting)return <div className="myWords" key={i.id}>{i.spec.goal}</div>
          const talk = i.thread!.mode === 'talk',
            d = i.decision,
            done = i.status === 'passed'
          const visit =
            concerns.find((c) => c.conversationItem === i.id && !c.done) ??
            concerns.find((c) => c.conversationItem === i.id)
          return (
            <div className="turn" id={'turn-' + i.id} key={i.id}>
              {!i.thread!.proactive && (i.thread!.parts??[i.spec.goal]).map((part,index)=><div key={index} className="myWords">{part}</div>)}
              <div className="voice">
                <strong>OpenGod</strong>
                {!talk && badge(i)}
                <time>
                  {new Date(i.created).toLocaleString('zh-CN', {
                    month: 'numeric',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    hour12: false
                  })}
                </time>
              </div>
              {i.thread!.skipped && <small>本轮回复已保留，记忆分析未通过校验。</small>}
              {i.thread!.notice&&<details className="basis"><summary>为什么现在告诉我</summary>{i.thread!.why}</details>}
              {i.thread!.proactive && !i.thread!.notice && (
                <div className="proactive">
                  <strong>{i.spec.title}</strong>
                  {i.thread!.why && <p>{i.thread!.why}</p>}
                  {i.thread!.basis && (
                    <details className="basis">
                      <summary>为什么现在做</summary>
                      {i.thread!.basis.facts.map((f) => {
                        const fact = memory.preferences.find(
                          (p) => !p.muted && p.id === f.id && p.changes === f.revision
                        )
                        return (
                          <p key={f.id}>{memory.enabled && fact ? fact.text : '相关记忆已更新或停用'}</p>
                        )
                      })}
                      {i.thread!.basis.signals.map((s) => (
                        <p key={s}>{s}</p>
                      ))}
                    </details>
                  )}
                </div>
              )}
              {d?.answer !== undefined && (
                <p className="chosen">
                  {d.question}　你选了「{d.options[d.answer].label}」
                </p>
              )}
              {i.status === 'decision' ? (
                decision(i)
              ) : done ? (
                <div className="reply"><Answer text={i.results.at(-1)?.text}/>{i.thread?.sourceUrl&&i.thread.lookup?.kind==='page'&&<small><a href={i.thread.sourceUrl} target="_blank" rel="noreferrer">查看原网页</a></small>}</div>
              ) : (
                <div className="reply">
                  {talk && i.status === 'running'
                    ? i.thread?.batch?'正在整理消息…':i.thread?.amended?'正在按补充要求调整…':i.thread?.sourceUrl?'正在整理网页内容…':i.thread?.lookup?.kind==='trending'?'正在读取 GitHub Trending…':i.thread?.lookup?'正在查阅公开资料…':i.thread?.inspection?'正在核对项目副本…':'正在思考…'
                    : !talk && ['running', 'queued'].includes(i.status) && !i.wait
                      ? '我在后台推进，你可以继续聊。  ' + i.note
                      : i.note}
                </div>
              )}
              {talk && done && usage(i)}
              {i.status !== 'decision' && (!talk || !done) && (
                <details className="turnDetail">
                  <summary>{talk ? '回复状态与操作' : '推进记录与验收'}</summary>
                  {detail(i)}
                </details>
              )}
              {(visit || (i === lastTask && i === last)) && (
                <ReturnVisit i={i} concern={visit} send={send} busy={busy} />
              )}
            </div>
          )
        })}
        {projectUpdate}
      </div>
    </div>
  )
}
