import React, { useState, useEffect, useRef } from 'react'
import {
  X,
  Search,
  Orbit,
  History,
  BookOpen,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Pause,
  Play,
  ChevronRight,
  ArrowLeft
} from 'lucide-react'
import type { atlas, Edge } from '../server/recall.ts'
import type { Preference } from '../server/dialogue.ts'
import type { Memory } from './dialogue.tsx'
import type { Item } from '../server/domain.ts'
import './atlas.css'

type Data = ReturnType<typeof atlas>
type Star = Preference & { project?: string }
const origin = (p: Star) =>
  p.project ? '项目 · ' + p.project : (p.importedFrom ?? (p.topic ? '对话' : '手动'))
const scope = (p: Star) =>
  p.project ? '仅本项目' : p.origin === '手动交代' ? '仅 Codex' : p.origin ? '协作对话' : '两个范围'
const date = (n?: number | null) =>
  n
    ? new Date(n).toLocaleString('zh-CN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
    : '早期记录 · 时间未知'
const short = (s: string, k = 10) =>
  Array.from(s).slice(0, k).join('') + (Array.from(s).length > k ? '…' : '')
const dust = Array.from({ length: 730 }, (_, i) => (
  <circle
    key={i}
    cx={((i + 2) * i * 163.391) % 800}
    cy={((i + 32) * i * 53.181) % 550}
    r={0.32 + (i % 9) * 0.103}
    fill={i % 9 ? '#cafbff' : '#ffdb97'}
    opacity={0.13 + (i % 11) * 0.053}
  />
))
const tabs = ['星空', '时间长河', '记忆档案']

function Sky({
  stars,
  links,
  pick,
  id,
  lit
}: {
  stars: Star[]
  links: Edge[]
  pick: (id: string) => void
  id: string
  lit: Set<string>
}) {
  const [pose, set] = useState({ x: 0, y: 0, z: 1 })
  const [spin, run] = useState(false)
  const drag = useRef<{ x: number; y: number; pose: typeof pose; moved: boolean } | null>(null)
  useEffect(() => {
    if (!spin) return
    let frame = 0,
      prev = performance.now()
    function tick(t: number) {
      const step = Math.min(60, t - prev) * 0.00014
      prev = t
      set((p) => ({ ...p, x: p.x + step }))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [spin])
  const points = stars.map((star, i) => {
    const u = stars.length === 1 ? 0 : 1 - (2 * (i + 0.5)) / stars.length
    const a = i * 2.399963 + pose.x
    const r = Math.sqrt(1 - u * u),
      v = r * Math.cos(a)
    const depth = v * Math.cos(pose.y) - u * Math.sin(pose.y)
    const k = pose.z * (1 + depth * 0.15)
    return {
      star,
      x: 400 + 300 * r * Math.sin(a) * k,
      y: 267 - 209 * (u * Math.cos(pose.y) + v * Math.sin(pose.y)) * k,
      depth
    }
  })
  const map = new Map(points.map((p) => [p.star.id, p]))
  const labels: { x: number; y: number }[] = []
  const visible = new Set<string>()
  for (const p of [...points].sort(
    (a, b) => Number(b.star.id === id) - Number(a.star.id === id) || b.depth - a.depth
  )) {
    if (
      p.x < 30 ||
      p.x > 770 ||
      p.y < 16 ||
      p.y > 505 ||
      labels.some((q) => Math.abs(q.x - p.x) < 164 && Math.abs(q.y - p.y) < 49)
    )
      continue
    visible.add(p.star.id)
    labels.push(p)
  }
  const zoom = (factor: number) => set((p) => ({ ...p, z: Math.min(2.2, Math.max(0.6, p.z * factor)) }))
  return (
    <div className="sky">
      <svg
        viewBox="0 0 800 550"
        aria-label="旋转记忆星球"
        onPointerDown={(e) => {
          run(false)
          drag.current = { x: e.clientX, y: e.clientY, pose, moved: false }
          if (!(e.target as Element).closest('[role=button]'))
            e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || !e.buttons) return
          const x = e.clientX - d.x,
            y = e.clientY - d.y
          if (Math.hypot(x, y) < 4 && !d.moved) return
          d.moved = true
          set({ ...d.pose, x: d.pose.x + x * 0.009, y: d.pose.y - y * 0.009 })
        }}
        onPointerCancel={() => (drag.current = null)}
      >
        <defs>
          <radialGradient id="atlasHalo">
            <stop stopColor="#ffc679" stopOpacity=".72" />
            <stop offset=".32" stopColor="#ffb15e" stopOpacity=".25" />
            <stop offset="1" stopColor="#e99a48" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="atlasBlue">
            <stop stopColor="#b6f9ff" stopOpacity=".86" />
            <stop offset=".38" stopColor="#65e4f7" stopOpacity=".19" />
            <stop offset="1" stopColor="#44cfe1" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g pointerEvents="none">
          {dust}
          {[-18, 18, 45].map((a) => (
            <ellipse
              key={a}
              cx="400"
              cy="268"
              rx="301"
              ry={a === 45 ? 184 : 116}
              transform={'rotate(' + a + ' 400 268)'}
              fill="none"
              stroke="#97d1cf"
              opacity=".105"
              strokeDasharray="3 6"
            />
          ))}
          {links.map(({ a, b, reason }, n) => {
            const A = map.get(a),
              B = map.get(b)
            if (!A || !B) return null
            const active = id === a || id === b
            return (
              <line
                key={n}
                x1={A.x}
                y1={A.y}
                x2={B.x}
                y2={B.y}
                stroke={active ? '#f6c080' : '#83c6ce'}
                opacity={active ? 0.8 : 0.26}
                strokeDasharray={reason.startsWith('共同') ? '5 5' : undefined}
              />
            )
          })}
        </g>
        {points
          .sort((a, b) => a.depth - b.depth || 0)
          .map(({ star: s, x, y, depth }) => {
            const active = s.id === id,
              hot = active || lit.has(s.id),
              color = hot ? '#ffe5af' : '#cdfaff',
              r = (active ? 8 : 5) + depth * 1.6
            return (
              <g
                key={s.id}
                role="button"
                aria-label={s.text}
                tabIndex={0}
                opacity={s.muted ? 0.35 : hot ? 1 : 0.83 + depth * 0.16}
                transform={'translate(' + x + ' ' + y + ')'}
                onClick={() => {
                  if (!drag.current?.moved) pick(s.id)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    run(false)
                    pick(s.id)
                  }
                }}
              >
                <circle r={active ? 58 : r * 5} fill={hot ? 'url(#atlasHalo)' : 'url(#atlasBlue)'} />
                <circle
                  r={r + 8}
                  stroke={color}
                  strokeOpacity={active ? 0.8 : 0.24}
                  fill="transparent"
                />
                <circle r={r} fill={color} />
                {active && <path d="M-27 0H27M0-27V27" stroke={color} opacity=".6" />}
                {visible.has(s.id) && (
                  <text
                    x={Math.max(-x + 85, Math.min(715 - x, 0))}
                    y="35"
                    fill={color}
                    textAnchor="middle"
                  >
                    {short(s.text, 9)}
                  </text>
                )}
              </g>
            )
          })}
      </svg>
      <div className="skyOps">
        <button aria-label="缩小" onClick={() => zoom(0.83)}>
          <ZoomOut />
        </button>
        <button aria-label="放大" onClick={() => zoom(1.2)}>
          <ZoomIn />
        </button>
        <button aria-label={spin ? '暂停旋转' : '自动旋转'} onClick={() => run(!spin)}>
          {spin ? <Pause /> : <Play />}
        </button>
        <button
          aria-label="复位"
          onClick={() => {
            run(false)
            set({ x: 0, y: 0, z: 1 })
          }}
        >
          <RotateCcw />
        </button>
      </div>
    </div>
  )
}

export function Atlas({
  memory,
  request,
  send,
  close,
  busy,
  turns,
  focus,
  manage
}: {
  memory: Memory
  request: (path: string, body: unknown) => Promise<Data>
  send: (path: string, body: unknown) => Promise<boolean>
  close: () => void
  busy: boolean
  turns: Item[]
  focus?: string
  manage: () => void
}) {
  const [data, load] = useState<Data>()
  const [err, fail] = useState('')
  const [tab, view] = useState(0),
    [filter, search] = useState(''),
    [focusOnly, local] = useState(false)
  const [current, select] = useState(''),
    [back, history] = useState<string[]>([])
  const [target, link] = useState(''),
    [draft, edit] = useState<string>(),
    [confirm, ask] = useState(false)
  const [generation, refresh] = useState(0),
    [turn, follow] = useState(focus ?? '')
  const stamp =
    memory.preferences.map((p) => p.id + '.' + p.version + '.' + p.muted).join() +
    turns[turns.length - 1]?.status +
    turns.length
  useEffect(() => {
    let live = true
    request('memory/atlas', {})
      .then((d) => {
        if (live) {
          load(d)
          fail('')
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [stamp, generation, request])
  const stars: Star[] = [
    ...memory.preferences,
    ...(memory.projects ?? []).flatMap((p) =>
      p.priorities.map((text, n) => ({ id: p.id + '-' + n, text, project: p.name + ' · ' + p.branch }))
    )
  ]
  const map = new Map(stars.map((p) => [p.id, p]))
  const recent = data?.recent ?? []
  const last = turn || recent[0]?.item
  const lit = new Set(recent.filter((r) => r.item === last).map((r) => r.id))
  const filtered = stars.filter(
    (s) =>
      (!turn || lit.has(s.id)) &&
      (s.text + ' ' + origin(s) + ' ' + scope(s)).toLowerCase().includes(filter.trim().toLowerCase())
  )
  const star =
    filtered.find((s) => s.id === current) ?? filtered.find((s) => lit.has(s.id)) ?? filtered[0]
  useEffect(() => {
    edit(undefined)
    ask(false)
    link('')
  }, [star?.id, star?.version])
  const edges = [...(data?.edges ?? [])]
  for (const p of memory.projects ?? [])
    for (let n = 1; n < p.priorities.length; n++)
      edges.push({ a: p.id + '-0', b: p.id + '-' + n, reason: '同一项目' })
  const nearby = new Map<string, string>()
  for (const e of edges)
    if (e.a === star?.id || e.b === star?.id) {
      const other = e.a === star.id ? e.b : e.a
      if (!nearby.has(other) && map.has(other)) nearby.set(other, e.reason)
    }
  function pick(id: string, save = true) {
    if (save && star && id !== star.id) history((h) => [...h.slice(-50), star.id])
    select(id)
    edit(undefined)
    ask(false)
    link('')
    if (!filtered.some((s) => s.id === id)) {
      search('')
      follow('')
    }
  }
  const visible = filtered.filter((s) => !focusOnly || s === star || nearby.has(s.id))
  const dotSet =
    star && !visible.slice(0, 160).includes(star)
      ? [star, ...visible.slice(0, 159)]
      : visible.slice(0, 160)
  const log = recent.filter((r) => r.id === star?.id)
  const timeline = [
    ...visible.map((p) => ({ p, text: p.text, at: p.updated ?? 0, old: false })),
    ...(data?.revisions ?? []).flatMap((r) => {
      const p = visible.find((s) => s.id === r.id)
      return p ? [{ p, text: r.text, at: r.until, old: true }] : []
    })
  ].sort((a, b) => b.at - a.at)
  const act = async (action: string, extra = {}) => {
    if (await send('memory', { action, id: star.id, ...extra })) {
      edit(undefined)
      ask(false)
      link('')
      refresh((n) => n + 1)
      if (action === 'forget') select('')
    }
  }
  const connected = edges.some(
    (e) => e.reason === '手动关联' && [e.a, e.b].includes(star?.id) && [e.a, e.b].includes(target)
  )
  return (
    <div className="atlas">
      <div className="atlasBar">
        <strong>OpenGod</strong>
        <span>记忆星图</span>
        <div className="atlasTabs">
          {tabs.map((label, n) => {
            const Icon = [Orbit, History, BookOpen][n]
            return (
              <button key={n} aria-pressed={tab === n} onClick={() => view(n)}>
                <Icon />
                {label}
              </button>
            )
          })}
        </div>
        <button onClick={manage}>管理记忆</button>
        <button aria-label="关闭星图" onClick={close}>
          <X />
        </button>
      </div>
      <div className="atlasStrip">
        <label>
          <Search />
          <input
            aria-label="搜索记忆"
            placeholder="搜索内容、来源或项目"
            value={filter}
            onChange={(e) => {
              search(e.target.value)
              select('')
              edit(undefined)
              ask(false)
              link('')
            }}
          />
        </label>
        <button aria-pressed={focusOnly} onClick={() => local(!focusOnly)}>
          只看关联
        </button>
        <button
          aria-pressed={!!turn}
          disabled={!last}
          onClick={() => {
            pick('', false)
            follow(turn ? '' : (last ?? ''))
          }}
        >
          {turn ? '返回全部' : '最近调取'}
        </button>
        <small>
          {visible.length} / {stars.length} 条 {memory.enabled ? '' : ' · 已停用'}
        </small>
      </div>
      {err && <p role="alert">{err}</p>}
      <div className="atlasGrid">
        <div className="cosmos">
          {!star ? (
            <div className="skyEmpty">
              <Orbit />
              <h2>{stars.length ? '这里没有匹配的记忆' : '这里还没有记忆'}</h2>
              <button
                onClick={() => {
                  if (stars.length) {
                    search('')
                    follow('')
                  } else manage()
                }}
              >
                {stars.length ? '清除筛选' : '添加或导入记忆'}
              </button>
            </div>
          ) : tab === 0 ? (
            <>
              <Sky stars={dotSet} links={edges} pick={pick} id={star.id} lit={lit} />
              <div className="atlasLegend">
                拖动旋转 · 金色为选中或调取的记忆 · 虚线为共同词
                {visible.length > 160 ? ' · 展示前 160 条，可搜索定位' : ''}
              </div>
            </>
          ) : (
            <div className={'atlasList ' + (tab === 1 ? 'river' : '')}>
              {(tab === 1
                ? timeline
                : visible.map((p) => ({ p, text: p.text, at: p.updated ?? 0, old: false }))
              ).map(({ p, text, at, old }, n) => (
                <button
                  key={p.id + n}
                  aria-pressed={star.id === p.id && !old}
                  onClick={() => pick(p.id)}
                >
                  <small>
                    {tab === 1 ? date(at) : origin(p)} ·{' '}
                    {old ? '此时被替换' : p.muted ? '已停用' : scope(p)}
                  </small>
                  <span>{text}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {star && (
          <div className="atlasDetail" key={star.id}>
            <div className="atlasRow">
              <small>
                {origin(star)} · {scope(star)}
              </small>
              {!!back.length && (
                <button
                  aria-label="返回上一颗"
                  onClick={() => {
                    pick(back.at(-1)!, false)
                    history(back.slice(0, -1))
                  }}
                >
                  <ArrowLeft />
                </button>
              )}
            </div>
            <h2>{star.text}</h2>
            <small>
              {date(star.updated)} {star.muted ? '· 已停用' : ''}
            </small>
            {star.quote && <blockquote>{star.quote}</blockquote>}
            {star.project ? (
              <button onClick={manage}>管理项目记忆</button>
            ) : (
              <>
                <div className="atlasActions">
                  <button onClick={() => edit(star.text)}>修改</button>
                  <button disabled={busy} onClick={() => act('mute', { on: !star.muted })}>
                    {star.muted ? '恢复使用' : '停用'}
                  </button>
                  <button disabled={busy} onClick={() => (confirm ? act('forget') : ask(true))}>
                    {confirm ? '确认遗忘' : '遗忘'}
                  </button>
                </div>
                {draft !== undefined && (
                  <>
                    <textarea
                      aria-label="编辑这条记忆"
                      value={draft}
                      maxLength={160}
                      onChange={(e) => edit(e.target.value)}
                    />
                    <button
                      disabled={busy || !draft.trim()}
                      onClick={() => act('save', { text: draft })}
                    >
                      保存修改
                    </button>
                    <button onClick={() => edit(undefined)}>取消</button>
                  </>
                )}
              </>
            )}
            <h3>关联 · {nearby.size}</h3>
            {[...nearby].map(([id, reason]) => (
              <button className="atlasRef" key={id} onClick={() => pick(id)}>
                <span>
                  {short(map.get(id)!.text, 21)}
                  <small>{reason}</small>
                </span>
                <ChevronRight />
              </button>
            ))}
            {!star.project && (
              <div className="atlasRow">
                <select
                  aria-label="关联另一条记忆"
                  value={target}
                  onChange={(e) => link(e.target.value)}
                >
                  <option value="">选择同范围记忆</option>
                  {memory.preferences
                    .filter((p) => star.id !== p.id && star.origin === p.origin)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {short(p.text, 30)}
                      </option>
                    ))}
                </select>
                <button
                  disabled={!target || busy}
                  onClick={() => act('link', { other: target, on: !connected })}
                >
                  {connected ? '取消关联' : '关联'}
                </button>
              </div>
            )}
            {!!log.length && (
              <>
                <h3>提供给 Agent 的记录</h3>
                {log.slice(0, 5).map((r) => (
                  <button
                    key={r.item}
                    className="atlasRef"
                    onClick={() => {
                      search('')
                      follow(r.item)
                      local(false)
                    }}
                  >
                    <span>
                      {short(turns.find((t) => t.id === r.item)?.spec.title ?? '后台事项', 21)}
                      <small>
                        {date(r.at)} · {r.reason}
                      </small>
                    </span>
                    <ChevronRight />
                  </button>
                ))}
              </>
            )}
            {(data?.revisions ?? []).some((r) => r.id === star.id) && (
              <>
                <h3>已替换 · 不再取用</h3>
                {data!.revisions
                  .filter((r) => r.id === star.id)
                  .map((r, j) => (
                    <blockquote key={j}>
                      {r.text}
                      <small>{date(r.until)}</small>
                    </blockquote>
                  ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
