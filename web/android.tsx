import React, { useEffect, useState } from 'react'
import type { androidBridge } from '../server/android-bridge.ts'
export type MobileState = ReturnType<ReturnType<typeof androidBridge>['state']>
type Code = { image: string; expires: number; kind: string }
type Props = {
  state: MobileState
  enabled: boolean
  request: (path: string, body: unknown) => Promise<any>
  reload: () => Promise<void>
}
export function AndroidPanel({ state, enabled, request, reload }: Props) {
  const [ip, choose] = useState(''),
    [code, show] = useState<Code>(),
    [busy, setBusy] = useState(false),
    [error, report] = useState('')
  const address = state.ips.includes(ip) ? ip : state.ips[0]
  useEffect(() => {
    if (location.hash === '#android') document.getElementById('android')?.scrollIntoView()
  }, [])
  useEffect(() => {
    if (state.paired || !enabled) show(undefined)
  }, [state.paired, enabled])
  async function act(kind: string) {
    if (busy) return
    setBusy(true)
    report('')
    try {
      const value = await request(
        'android/' + kind,
        kind === 'start' || kind === 'install' ? { ip: address } : {}
      )
      show(value.image ? { ...value, kind } : undefined)
      await reload()
    } catch {
      report('未能完成，请检查 Mac 局域网连接、主动发现开关和端口后重试。')
    } finally {
      setBusy(false)
    }
  }
  const at = (t: number) => new Date(t).toLocaleTimeString('zh-CN')
  const download = code?.kind === 'install'
  const display =
    enabled &&
    !state.paired &&
    code &&
    code.expires > Date.now() &&
    (download ? state.download : state.expires === code.expires)
  return (
    <section className="decisionCard care" id="android" aria-label="安卓通知">
      <div className="careHeading">
        <h2>安卓通知</h2>
        <strong role="status">
          {!enabled
            ? '已暂停'
            : state.error
              ? '需重新连接'
              : state.paired
                ? '已配对'
                : state.expires
                  ? '等待手机扫码'
                  : '未配对'}
        </strong>
      </div>
      <p>
        同一局域网内，手机筛选各应用的取件、出行、会议、续费、故障和邀约等提醒。只传类别、时间和匿名标识，不传通知原文。
      </p>
      {!enabled ? (
        <p>请开启主动发现并恢复调度。</p>
      ) : !state.paired ? (
        <>
          <p>
            先在可信 Wi-Fi 中用手机浏览器扫码下载安装包，再打开 OpenGod
            扫配对码。配对后允许「通知使用权」，选择范围并开启感知。
          </p>
          {!address ? (
            <p>没有可用的局域网 IPv4 地址，请检查网络。</p>
          ) : (
            <div className="careHeading">
              <select
                aria-label="Mac 局域网地址"
                value={address}
                onChange={(e) => choose(e.target.value)}
                disabled={busy || !!state.expires || state.download}
              >
                {state.ips.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              {state.canDownload && !state.download && (
                <button disabled={busy} onClick={() => act('install')}>
                  1 · 下载安装包
                </button>
              )}
              {state.download && (
                <button disabled={busy} onClick={() => act('end-download')}>
                  停止提供安装包
                </button>
              )}
              <button className="primary" disabled={busy} onClick={() => act('start')}>
                {state.expires ? '刷新配对码' : '2 · 生成配对码'}
              </button>
            </div>
          )}
          {display && (
            <div className="mobileCode">
              <img
                width="228"
                height="228"
                alt={download ? '仅下载安装包' : '仅供 OpenGod 扫描的配对码'}
                src={'data:image/png;base64,' + code.image}
              />
              <div>
                <strong>{download ? '手机浏览器扫码下载 APK' : '打开手机 OpenGod 扫码配对'}</strong>
                <p>
                  {download
                    ? '临时下载链接使用局域网 HTTP，仅提供安装包，请在可信网络使用。'
                    : '请勿分享配对码。仅允许一台手机接入，不开放工作台。'}
                </p>
                <small>{at(code.expires)} 失效</small>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <p>
            接收地址 {state.ip} · 本次运行已接收 {state.count} 条新事件
          </p>
          <p>
            {state.lastTest ? '连接自检 ' + at(state.lastTest) : '可在手机点「检查 Mac 连接」'} ·{' '}
            {state.last ? '最近接收 ' + at(state.last) : '尚未收到通知事件'}
          </p>
        </>
      )}
      {state.error && <p role="alert">{state.error}</p>}
      {error && <p role="alert">{error}</p>}
      {(state.paired || !!state.expires) && (
        <button
          disabled={busy}
          onClick={() => {
            if (!state.paired || confirm('将撤销手机授权并清除安卓发现摘要，已生成的草稿仍保留。'))
              void act('disconnect')
          }}
        >
          {state.paired ? '断开并清除安卓摘要' : '取消配对'}
        </button>
      )}
    </section>
  )
}
