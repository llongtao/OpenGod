import { Domestic } from './domestic.tsx'
import React from 'react'
import type { Sense } from '../server/sense.ts'
import type { Item, Status } from '../server/domain.ts'

export type SenseState = ReturnType<Sense['state']>
export type DesktopState = ReturnType<
  ReturnType<typeof import('../server/desktop.ts').desktopHost>['state']
> & { standalone: boolean; bundledMac?: boolean }
type Props = {
  permission?: React.ReactNode
  desktop?: DesktopState
  children?: React.ReactNode
  state?: SenseState
  items: Item[]
  labels: Record<Status, string>
  open: (id: string) => void
  send: (path: string, body: unknown) => Promise<boolean>
  busy: boolean
}

const categories = {
  request: '收到请求',
  pledge: '我的承诺',
  waiting: '等待回复',
  invite: '访谈邀请',
  renewal: '自动续费',
  grant: '已获赠额度',
  meeting: '近期会议',
  birthday: '生日',
  ending: '订阅结束',
  other: '其他',
  closed: '已关闭'
}
const actions = {
  useful: '有用',
  done: '已处理',
  less: '少看这类',
  restore: '恢复',
  keep: '决定保留',
  cancel: '打算取消'
}
const dayOnly = (ms: number) => new Date(ms).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
const format = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })

export function SensePage({
  permission,
  desktop,
  children,
  state,
  items,
  labels,
  open,
  send,
  busy
}: Props) {
  const linked = new Map(items.map((i) => [i.id, i]))
  function detail(id: string) {
    const item = linked.get(id)
    return item ? (
      <button className="link" onClick={() => open(id)}>
        {labels[item.status]} · 打开详情
      </button>
    ) : (
      <small>关联事项暂不可用</small>
    )
  }
  function feedback(id: string, action: keyof typeof actions) {
    return (
      <button disabled={busy} onClick={() => send('sense/feedback', { id, action })}>
        {actions[action]}
      </button>
    )
  }

  return (
    <div className="sense">
      {desktop && state && (
        <section className="decisionCard care desktopSource">
          <div className="careHeading">
            <h1>桌面通知</h1>
            {desktop.standalone || desktop.enabled ? (
              <button
                role="switch"
                aria-label="桌面通知"
                aria-checked={desktop.enabled}
                className={desktop.enabled ? '' : 'primary'}
                disabled={busy}
                onClick={() => send('desktop/enable', { enabled: !desktop.enabled })}
              >
                {permission ? '暂不开启' : desktop.enabled ? '关闭通知感知' : '开启通知感知'}
              </button>
            ) : null}
          </div>
          <p>
            从系统可见的通知里识别邀请、会议、取件和异常，自动准备草稿或核对清单。不会替你发送或确认。
          </p>
          <p>
            只在本机分类，不保存通知原文。仅将分类摘要和记录日期交给 Codex，所有来源每 24
            小时合计最多准备 3 件，会消耗额度。
          </p>
          {!state.enabled && !desktop.standalone ? (
            <p>
              主动发现已关闭。恢复后会继续使用之前开启的来源。{' '}
              <button onClick={() => send('sense/enable', { enabled: true })} disabled={busy}>
                恢复主动发现
              </button>
            </p>
          ) : permission ? (
            permission
          ) : desktop.enabled ? (
            <div className="desktopStatus" role="status">
              <span>
                {state.paused
                  ? '已暂停，暂不检查通知。'
                  : desktop.access === 'denied'
                    ? '当前无法读取通知，请检查系统权限。'
                    : desktop.access === 'idle'
                      ? '正在检查系统通知…'
                      : desktop.access !== 'ok'
                        ? '暂时无法读取通知中心，将自动重试。'
                        : desktop.scanned
                          ? '已连接 · 本次看到 ' +
                            desktop.scanned +
                            ' 张通知，新增 ' +
                            desktop.kept +
                            ' 条线索。'
                          : '已连接 · 正在等待新通知。当前未看到可读卡片。'}
              </span>
              {!state.paused && (
                <button disabled={busy} onClick={() => send('desktop/check', {})}>
                  立即检查
                </button>
              )}
            </div>
          ) : null}
          <small>
            {desktop.platform === 'darwin'
              ? 'Mac 需要辅助功能权限。'
              : 'Windows 使用系统自带的 UI 自动化接口。'}
            不截屏、不打开聊天。隐藏预览、折叠或短暂出现的通知可能漏掉。
          </small>
        </section>
      )}
      {state?.enabled && !state.unavailable && (
        <>
          <h2>近期发现</h2>
          {!state.items.length && <p>暂无需要准备或观察的事项。</p>}
          {state.items.map((item) => (
            <article key={item.id} className="decisionCard care">
              <div className="careHeading">
                <strong>
                  {item.category} · {item.source}
                </strong>
                <small>
                  {item.due
                    ? '关键时间 ' + (item.kind === 'meeting' ? format(item.due) : dayOnly(item.due))
                    : '发现于 ' + format(item.at)}
                </small>
              </div>
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
              <p>{item.reason}</p>
              {item.kind === 'renewal' && (
                <div className="senseActions">
                  {item.feedback === 'cancel' ? (
                    <strong>你打算取消。请在官方账户核实，实际关闭后再标记已处理。</strong>
                  ) : (
                    <>
                      {feedback(item.id, 'keep')}
                      {feedback(item.id, 'cancel')}
                      <small>只记录意向，不更改订阅。取消前保留提醒。</small>
                    </>
                  )}
                </div>
              )}
              <div className="senseActions">
                {item.itemId ? detail(item.itemId) : <span>{item.status}</span>}
                {item.feedback === 'cancel' ? null : item.feedback === 'useful' ? (
                  <strong>已标有用</strong>
                ) : (
                  feedback(item.id, 'useful')
                )}
                {feedback(item.id, 'done')}
                {item.feedback !== 'cancel' && feedback(item.id, 'less')}
              </div>
            </article>
          ))}
        </>
      )}
      <details className="otherSources" open={['#chats', '#android'].includes(location.hash)}>
        <summary>其他来源与设置</summary>
        {state && (
          <section className="decisionCard care">
            <div className="careHeading">
              <h3>主动发现总开关</h3>
              <button
                role="switch"
                aria-label="主动发现"
                aria-checked={state.enabled}
                disabled={busy}
                onClick={() => send('sense/enable', { enabled: !state.enabled })}
              >
                {state.enabled ? '关闭主动发现' : '开启主动发现'}
              </button>
            </div>
            <p>
              关闭后暂停所有来源和新的准备任务，保留已生成的内容。邮件与日历可通过本机 Codex
              同步，也可导入文件。
            </p>
            {state.unavailable && <p>暂时无法读取来源，请稍后查看。</p>}
            {state.sources.map((row) => (
              <article className="careHeading" key={row.source}>
                <strong>{row.source}</strong>
                <span>
                  最近导入 {format(row.syncedAt)} · 新增 {row.kept} 条
                </span>
              </article>
            ))}
          </section>
        )}
        {state && <Domestic busy={busy} send={send} />}
        {children}
      </details>
      {state && (state.enabled || state.feedback.length > 0) && (
        <details className="otherSources feedbackPanel">
          <summary>筛选与反馈</summary>
          {state.enabled && !state.unavailable && (
            <p>
              本次忽略 {state.ignored} 条，抑制旧信号、重复或已隐藏的信号共 {state.suppressed} 条。
            </p>
          )}
          <p>{state.reflection}</p>
          {state.enabled && <p>{state.review}</p>}
          {state.feedback.map((row) => (
            <article key={row.id} className="careHeading">
              <span>
                {categories[row.kind]} · {row.feedback && actions[row.feedback]} ·{' '}
                {linked.get(row.itemId ?? '')?.spec.title || row.id}
              </span>
              {row.itemId && detail(row.itemId)}
              {feedback(row.id, 'restore')}
            </article>
          ))}
        </details>
      )}
    </div>
  )
}
