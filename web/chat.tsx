import React from 'react'

export type ChatRow = {
  source: '微信后台' | '飞书' | '钉钉' | '微信' | '微信资料库' | '微信自动同步'
  enabled: boolean
  status: string
  last: number | null
  scanned: number
  kept: number
}

export type WechatState = {
  stage: 'idle' | 'setup' | 'choose' | 'copy' | 'manual' | 'checking'
  configured: boolean
}
type Props = {
  wechat?: WechatState
  available?: boolean
  bundled?: boolean
  login?: (path: string, body: unknown) => Promise<Ticket & { ok?: boolean }>
  rows: ChatRow[]
  send: (path: string, body: unknown) => Promise<boolean>
  busy: boolean
}

function WechatCard({
  row,
  session,
  available,
  busy,
  send
}: {
  row: ChatRow
  session: WechatState
  available?: boolean
  busy: boolean
  send: Props['send']
}) {
  const [problem, setProblem] = React.useState('')
  const pairing = session.stage !== 'idle'
  const linked = session.configured && row.enabled
  const checking = session.stage === 'checking'
  const working = linked && available && /^(检查完成|仅读到部分近期消息)/.test(row.status)
  const source = row.source
  const start = async () => {
    setProblem('')
    await send('chat/wechat/start', {})
  }
  const finish = async (token: string) => {
    if (!/^wfi_[A-Za-z0-9_-]{43}$/.test(token.trim())) {
      setProblem('请在授权窗口点「复制凭据」，再粘贴到这里。')
      return
    }
    setProblem('')
    if (!(await send('chat/wechat/finish', { token: token.trim() })))
      setProblem('未能验证授权，请检查所选账号、会话和服务状态。')
  }
  return (
    <article aria-label={source} className="wxConnect">
      <div className="careHeading">
        <strong>微信历史同步（可选）</strong>
        <span className={working ? 'wxReady' : 'wxWaiting'}>
          {pairing
            ? checking
              ? '正在验证'
              : '等待确认'
            : !available
              ? '发现已暂停'
              : working
                ? '自动感知中'
                : linked
                  ? '已配置'
                  : '未连接'}
        </span>
        {!pairing && !linked && (
          <button className="primary" disabled={busy || !available} onClick={start}>
            连接微信
          </button>
        )}
      </div>
      <p>只读你选择的单聊，发现承诺、请求和合作邀请。每 5 分钟检查近 7 天的消息，最多 12 个会话。</p>
      {!available && <p>请先开启上方的主动发现，并恢复调度。</p>}
      {!linked && !pairing && (
        <p>
          首次连接会打开本机授权窗口。有辅助功能权限时，OpenGod
          会尝试开启本机服务并填好应用名。会话由你选择。
        </p>
      )}
      {pairing && (
        <div className="wxPair">
          <strong>
            {checking
              ? '正在核对读取权限…'
              : session.stage === 'copy'
                ? '最后一步，粘贴授权'
                : session.stage === 'manual'
                  ? '请在授权窗口完成设置'
                  : '选好会话后确认授权'}
          </strong>
          <p>首次使用请先完成账号连接。在授权窗口选定单聊，点「创建授权」和「复制凭据」。</p>
          <details open={session.stage === 'manual' || undefined}>
            <summary>没有看到会话选择？</summary>
            <p>
              进入「数据集成」，点「开启服务」和「添加应用」，名称填
              OpenGod。只勾选「授权账号信息」「会话列表」「消息分页」，再选择单聊。
            </p>
          </details>
          <label>
            粘贴授权后自动开始
            <input
              aria-label="粘贴微信授权"
              autoComplete="off"
              type="password"
              placeholder="点这里粘贴，不要输入微信密码"
              value=""
              onChange={() => {}}
              disabled={busy || checking || !available}
              onPaste={(e) => {
                e.preventDefault()
                void finish(e.clipboardData.getData('text/plain'))
              }}
            />
          </label>
          <small>凭据仅存于本机个人数据目录的受限明文文件，断开后删除。不会自动读取剪贴板。</small>
          {problem && <p role="alert">{problem}</p>}
          <div className="careHeading">
            <button disabled={busy || checking || !available} onClick={start}>
              重新打开授权窗口
            </button>
            <button disabled={busy} onClick={() => send('chat/wechat/cancel', {})}>
              取消连接
            </button>
          </div>
        </div>
      )}
      {linked && !pairing && (
        <>
          <p role="status">
            {row.status} {row.last ? ' · ' + new Date(row.last).toLocaleTimeString('zh-CN') : ''} · 扫描{' '}
            {row.scanned} 条 · 保留 {row.kept} 条
          </p>
          <div className="careHeading">
            <button disabled={busy || !available} onClick={() => send('chat/check', { source })}>
              立即检查
            </button>
            <button disabled={busy || !available} onClick={start}>
              重新授权
            </button>
            <button disabled={busy} onClick={() => send('chat/enable', { source, enabled: false })}>
              断开微信
            </button>
          </div>
        </>
      )}
    </article>
  )
}
export function ChatPanel({ rows, send, busy, login, bundled = false, wechat, available }: Props) {
  React.useEffect(() => {
    if (location.hash === '#chats') document.getElementById('chats')?.scrollIntoView()
  }, [])
  return (
    <section id="chats" className="decisionCard care chatPanel" aria-label="聊天来源" aria-busy={busy}>
      <h2>聊天来源 · 只读</h2>
      {rows
        .filter((r) => r.source === '微信后台')
        .map((r) => (
          <article key={r.source} className="wxConnect" aria-label={r.source}>
            <div className="careHeading">
              <strong>微信后台感知</strong>
              <label>
                <input
                  type="checkbox"
                  aria-label="启用微信后台"
                  disabled={busy}
                  checked={r.enabled}
                  onChange={() => send('chat/enable', { source: r.source, enabled: !r.enabled })}
                />
                {r.enabled ? '已开启' : '未开启'}
              </label>
              <button
                type="button"
                disabled={busy || !r.enabled}
                aria-label="立即检查微信后台"
                onClick={() => send('chat/check', { source: r.source })}
              >
                立即检查
              </button>
            </div>
            <p>
              Mac 和 Windows 每 5 秒检查系统通知和微信会话预览。不需要切到微信，不截图，不解锁数据库。
            </p>
            <p>
              只根据明确的来信或提及准备草稿，不把预览当成你的承诺。隐藏的正文、被覆盖的消息和短暂通知可能漏读。
            </p>
            <p role="status">{r.status}</p>
            {r.enabled && r.status.includes('辅助功能') && (
              <p>
                <a href="x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility">
                  打开辅助功能设置
                </a>
                。列表里没有 OpenGod 时，点「＋」添加当前的 OpenGod.app。无需屏幕录制权限，授权后自动重试。
              </p>
            )}
            {r.enabled && r.last != null && (
              <small>
                上次检查 {new Date(r.last).toLocaleTimeString('zh-CN')} · 当前保留 {r.kept} 条
              </small>
            )}
          </article>
        ))}
      <p>
        微信自动同步无需打开聊天窗口。飞书、钉钉每 15 分钟检查近 7 天最多 150 条消息。
        不截图，不操作聊天应用，不自动发送。原文不入库，仅将脱敏摘要交给 Codex。
      </p>
      {!rows.length && <p role="status">暂无可用的聊天来源</p>}
      {bundled &&
        wechat &&
        rows
          .filter((r) => r.source === '微信自动同步')
          .map((row) => (
            <WechatCard
              key={row.source}
              row={row}
              busy={busy}
              session={wechat}
              available={available}
              send={send}
            />
          ))}
      {rows
        .filter((r) => r.source !== '微信后台' && (!bundled || !wechat || r.source !== '微信自动同步'))
        .map(({ source, enabled, status, last, scanned, kept }) => (
          <article key={source} aria-label={source}>
            <div className="careHeading">
              <strong>{source === '微信' ? '微信窗口提示' : source}</strong>
              <label>
                <input
                  type="checkbox"
                  checked={enabled}
                  disabled={busy}
                  aria-label={`启用${source}`}
                  onChange={() => send('chat/enable', { source, enabled: !enabled })}
                />
                {enabled ? '已启用' : '未启用'}
              </label>
              <button
                type="button"
                disabled={busy || !enabled}
                aria-label={`立即检查${source}`}
                onClick={() => send('chat/check', { source })}
              >
                立即检查
              </button>
            </div>
            {source === '微信' && (
              <p>仅 Mac 前台会话，每分钟读取可访问文字。发送者不明时只归类，不立项。</p>
            )}
            {source === '微信自动同步' && (
              <>
                <p>使用本机 WeFlow-Lite 服务，每 5 分钟检查近 7 天的消息，最多 12 个授权单聊。</p>
                {enabled && (
                  <details className="domestic" open={status.startsWith('等待连接') || undefined}>
                    <summary>配置 WeFlow 只读连接</summary>
                    <p>
                      仅授权账号信息、会话列表和消息分页。凭据以明文保存在本机个人数据目录，关闭来源即删除。
                    </p>
                    <form
                      autoComplete="off"
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const form = e.currentTarget
                        const fields = new FormData(form)
                        const payload = {
                          port: Number(fields.get('port')),
                          token: fields.get('token'),
                          bundled
                        }
                        form.reset()
                        await send('chat/weflow', payload)
                      }}
                    >
                      <label>
                        本机端口
                        <input
                          type="number"
                          required
                          name="port"
                          min={1024}
                          max={65535}
                          defaultValue={17870}
                        />
                      </label>
                      <label>
                        WeFlow 应用凭据
                        <input
                          type="password"
                          name="token"
                          required
                          autoComplete="new-password"
                          pattern="wfi_[a-zA-Z0-9_\-]{43}"
                          placeholder="wfi_…"
                        />
                      </label>
                      <button type="submit" disabled={busy}>
                        保存到本机并连接
                      </button>
                    </form>
                  </details>
                )}
              </>
            )}
            {source === '微信资料库' && (
              <p>
                只读检查 <code>~/.opengod/chatlab/</code> 下已授权的 ChatLab SQLite、JSON 和 JSONL
                文件。需要 ownerId。每 15 分钟检查近 7 天，最多 300 条。
              </p>
            )}
            <p role="status">
              {status} ·{' '}
              {last === null
                ? '尚未检查'
                : '上次检查 ' + new Date(last).toLocaleString('zh-CN', { hour12: false })}
            </p>
            {login && enabled && !source.startsWith('微信') && /授权|登录|权限/.test(status) && (
              <SignIn source={source} login={login} />
            )}
            <p>
              扫描 {scanned} 条 · 保留 {kept} 条
            </p>
          </article>
        ))}
    </section>
  )
}

type Ticket = { url: string; png: string; expires: number }
function Qr({ value }: { value: string }) {
  const canvas = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => {
    let live = true
    const data = Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0))
    void createImageBitmap(new Blob([data], { type: 'image/png' }))
      .then((bitmap) => {
        const el = canvas.current
        if (live && el) {
          el.width = bitmap.width
          el.height = bitmap.height
          el.getContext('2d')?.drawImage(bitmap, 0, 0)
        }
        bitmap.close()
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [value])
  return <canvas ref={canvas} aria-label="飞书官方授权码" />
}
function SignIn({ source, login }: { source: ChatRow['source']; login: NonNullable<Props['login']> }) {
  const [ticket, show] = React.useState<Ticket>()
  const [running, wait] = React.useState(false)
  const [message, say] = React.useState('')
  React.useEffect(() => {
    if (!ticket) return
    const timer = setTimeout(
      () => {
        show(undefined)
        say('二维码已过期，请重新发起授权')
      },
      Math.max(0, ticket.expires - Date.now())
    )
    return () => clearTimeout(timer)
  }, [ticket])
  async function begin() {
    wait(true)
    say(source === '钉钉' ? '请在钉钉官方页面完成登录。' : '正在请求飞书授权…')
    try {
      const result = await login('chat/login', { source, step: ticket ? 'finish' : 'begin' })
      if (result.url) {
        show(result)
        say('请在飞书确认后点下方按钮。')
      } else {
        show(undefined)
        say('已提交，正在核对消息读取权限。')
      }
    } catch (err) {
      show(undefined)
      say(err instanceof Error ? err.message : '授权未完成')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="chatLogin">
      {ticket && (
        <>
          <a href={ticket.url} rel="noopener noreferrer" target="_blank">
            打开飞书官方授权页
          </a>
          <Qr value={ticket.png} />
        </>
      )}
      <button type="button" disabled={running} onClick={begin}>
        {ticket ? '我已在飞书授权' : source === '钉钉' ? '登录钉钉' : '授权飞书只读消息'}
      </button>
      {message && <small role="status">{message}</small>}
    </div>
  )
}
