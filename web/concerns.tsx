import React, { useState } from 'react'
import { Heart, ArrowRight } from 'lucide-react'
import type { Concern } from '../server/concerns.ts'
import type { Initiative } from '../server/initiative.ts'
import type { Reading } from '../server/care-host.ts'

const kinds = {
  promise: [
    '记住承诺',
    '答应周五前把旅行安排发给家人',
    '一起梳理兑现承诺的最小步骤，并写一份可以直接修改的简短草稿。'
  ],
  follow: [
    '等个回复',
    '等维修师傅确认上门时间',
    '帮我拟一条自然、有礼貌的跟进消息，另准备一个没有回复时的备选方案。'
  ],
  routine: ['照顾日常', '每周整理一次相册', '给我一个今天能做完的 10 分钟小计划，并告诉我怎样算完成。']
}
const cadence = { once: '仅一次', daily: '每天', weekly: '每周' }
const localTime = (at: number) => {
  const d = new Date(at)
  return new Date(at - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export type CareState = ReturnType<Initiative['state']>
type Props = {
  initiative: CareState
  open: (id: string) => void
  status: (id: string) => string
  all: Concern[]
  busy: boolean
  send: (path: string, body: unknown) => Promise<boolean>
  prepare: (goal: string) => void
}

const when = (at: number) => new Date(at).toLocaleString('zh-CN', { hour12: false })
function available({ free, total }: Reading) {
  const amount = free < 1048576 ? free.toLocaleString('zh-CN') + ' 字节'
    : free < 1073741824 ? (free / 1048576).toFixed(2) + ' MiB' : (free / 1073741824).toFixed(2) + ' GiB'
  return amount + '（' + (free / total * 100).toFixed(2) + '%）'
}

type CareProps = Omit<Props, 'all' | 'prepare'> & { manage?: () => void }

export function CarePanel({ initiative: care, open, status, send, busy, manage }: CareProps) {
  const [latest, ...older] = care.history
  const history = care.enabled ? older : care.history
  function record(event: CareState['history'][number]) {
    const { result, after, itemId, recoveredAt } = event
    const optimizing = event === latest && care.status === '正在优化重复缓存'
    return (
      <article key={event.id}>
        <strong>{when(event.startedAt)} · 空间不足</strong>
        <span> · {recoveredAt == null ? '尚未确认恢复' : when(recoveredAt) + ' 已恢复'}</span>
        <p>检测可用 {available(event.before)} · 复查{after ? '可用 ' + available(after) : '暂无读数'}</p>
        {result && (
          <p>
            已处理 {result.files} 个文件，跳过 {result.skipped} 个 · 逻辑量 {result.bytes.toLocaleString('zh-CN')} 字节（不代表实际释放空间）
          </p>
        )}
        {itemId ? (
          <button className="link" onClick={() => open(itemId)}>查看复盘详情 · {status(itemId)}</button>
        ) : !optimizing && <small>{event.status}</small>}
      </article>
    )
  }
  return (
    <section className="decisionCard care">
      <div className="careHeading">
        <strong>主动照看 · 本机存储 · {care.status}</strong>
        {manage ? (
          <button className="link" onClick={manage}>查看照看记录与设置 <ArrowRight size={14} /></button>
        ) : (
          <button
            className={care.enabled ? '' : 'primary'}
            disabled={busy}
            onClick={() => send('initiative/enable', { enabled: !care.enabled })}
          >
            {care.enabled ? '停用主动照看' : '启用主动照看'}
          </button>
        )}
      </div>
      {!manage && (
        <p>
          开启后立即检查，此后每 15 分钟采样。可用空间低于 10% 时，仅对已结束事项的 OpenGod 自有重复依赖缓存做一次写时复制优化，不删除个人文件。
          每次低空间事件首次复查后，本机 Codex 会根据汇总数字复盘一次，消耗额度。可用空间达到 12% 才算恢复，之前只跟进采样。
        </p>
      )}
      {care.enabled && (
        <p>
          {care.last && care.checkedAt != null && <>最近实测 {when(care.checkedAt)} 可用 {available(care.last)} · </>}
          下次检查 {care.nextCheckAt == null || care.nextCheckAt <= Date.now() ? '等待调度' : when(care.nextCheckAt)}
        </p>
      )}
      {care.enabled && latest && record(latest)}
      {!manage && history.length > 0 && (
        <details>
          <summary>历史照看记录 · {history.length}</summary>
          {history.map(record)}
        </details>
      )}
    </section>
  )
}

export function Life(props: Props) {
  const { all, busy, send, prepare, open, status } = props
  const [autoDraft, allow] = useState(false)
  const [kind, choose] = useState<Concern['kind']>('promise')
  const [time, schedule] = useState(() => localTime(Date.now() + 3600000))
  const [title, write] = useState('')
  const [repeat, setRepeat] = useState<Concern['cadence']>('once')
  const active = all.filter((i) => !i.done)
  const past = all.filter((i) => i.done).sort((a, b) => b.done! - a.done!)
  const now = Date.now()
  const act = (i: Concern, action: string) => send('concerns/act', { id: i.id, rev: i.rev, action })
  function card(i: Concern) {
    const due = !i.done && i.due <= now
    return (
      <article key={i.id} className={'decisionCard thread' + (due ? ' due' : '')}>
        <small>
          {kinds[i.kind][0]} · {i.done ? '已办妥' : due ? '现在可以跟进' : '下次跟进'} ·{' '}
          {new Date(i.done || i.due).toLocaleString('zh-CN', { hour12: false })} · {cadence[i.cadence]}
          {i.count > 0 ? ' · 已完成 ' + i.count + ' 次' : ''}
        </small>
        <h3>{i.title}</h3>
        {i.conversationItem && <button className="link" onClick={()=>open(i.conversationItem!)}>回到对话</button>}
        {i.draftId ? (
          <button className="link" onClick={() => open(i.draftId!)}>
            看草稿 · {status(i.draftId)}
          </button>
        ) : (
          !i.done &&
          i.autoDraft && (
            <p>
              {i.draftFailed ? '没有建成草稿，可以手动准备。' : '跟进前 30 分钟内会自动准备一次草稿。'}
            </p>
          )
        )}
        <div className="actions">
          {!i.done && (
            <>
              <button className="primary" disabled={busy} onClick={() => act(i, 'done')}>
                {i.cadence === 'once' ? '办妥了' : '完成这次'}
              </button>
              {due && (
                <button disabled={busy} onClick={() => act(i, 'later')}>
                  一小时后再问
                </button>
              )}
              {!i.conversationItem && (!i.autoDraft || i.draftFailed) && (
                <button
                  disabled={busy}
                  onClick={() =>
                    prepare(kinds[i.kind][2] + ' 只生成文字，不发送、不代办。\n事情是：' + i.title)
                  }
                >
                  准备草稿 <ArrowRight size={14} />
                </button>
              )}
            </>
          )}
          <button
            className="link"
            disabled={busy}
            onClick={() => {
              if (
                confirm(
                  i.autoDraft
                    ? '删除牵挂并停止提醒？已创建的草稿事项会保留，可在全部事项中管理。'
                    : '从本机删除这条牵挂并停止后续提醒？'
                )
              )
                act(i, 'forget')
            }}
          >
            忘掉
          </button>
        </div>
      </article>
    )
  }
  return (
    <div className="life">
      {props.initiative && <CarePanel {...props} />}
      <h1>我的牵挂</h1>
      <p>把容易搁下的小事交给我。到了约好的时间，我会回来问进展。</p>
      <div className="columns">
        <div>
          <h2>
            <Heart />
            还记着 <b>{active.length}</b>
          </h2>
          {active.length ? (
            active.map(card)
          ) : (
            <div className="empty">
              眼下没有挂心的事。
              <br />
              可以先从答应别人的一件小事开始。
            </div>
          )}
          {!!past.length && (
            <details>
              <summary>已办妥 · {past.length}</summary>
              {past.map(card)}
            </details>
          )}
        </div>
        <form
          className="decisionCard"
          onSubmit={async (e) => {
            e.preventDefault()
            if (
              await send('concerns/add', {
                kind,
                title,
                due: new Date(time).getTime(),
                cadence: repeat,
                autoDraft
              })
            ) {
              write('')
              allow(false)
            }
          }}
        >
          <h3>替我记着</h3>
          <div className="actions">
            {(Object.keys(kinds) as Concern['kind'][]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => {
                  allow(false)
                  choose(k)
                  setRepeat(k === 'routine' ? 'weekly' : 'once')
                }}
              >
                {kinds[k][0]}
              </button>
            ))}
          </div>
          <label>
            什么事？
            <textarea
              name="concern"
              required
              rows={3}
              maxLength={160}
              value={title}
              onChange={(e) => {
                allow(false)
                write(e.target.value)
              }}
              placeholder={kinds[kind][1]}
            />
          </label>
          <label>
            什么时候问你？
            <input
              type="datetime-local"
              required
              name="due"
              value={time}
              onChange={(e) => schedule(e.target.value)}
            />
          </label>
          <div className="actions">
            {(Object.keys(cadence) as Concern['cadence'][]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={repeat === k}
                onClick={() => {
                  allow(false)
                  setRepeat(k)
                }}
              >
                {cadence[k]}
              </button>
            ))}
          </div>
          {repeat === 'once' && (
            <label className="toggle">
              <input
                type="checkbox"
                name="autoDraft"
                checked={autoDraft}
                onChange={(e) => allow(e.target.checked)}
              />
              提前 30 分钟自动准备一次草稿
            </label>
          )}
          {autoDraft && (
            <p>
              允许将这条内容交给 Codex 并使用额度。不足 30
              分钟会尽快开始。只写草稿，不发送。请勿填写敏感信息。
            </p>
          )}
          <button disabled={busy || !title.trim()} className="primary wide">
            记下来
          </button>
          <small>默认仅存本机。服务运行时在 8–22 点尝试 macOS 通知。手动准备草稿可先预览。</small>
        </form>
      </div>
    </div>
  )
}
