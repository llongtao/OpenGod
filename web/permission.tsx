import React, { useEffect, useState } from 'react'
import { Bell, ArrowUpRight } from 'lucide-react'

type Props = {
  bundled: boolean
  wechat: boolean
  busy: boolean
  send: (path: string, body: unknown) => Promise<boolean>
  recheck: () => Promise<void>
}

export function PermissionGuide({ bundled, wechat, busy, send, recheck }: Props) {
  const [checked, setChecked] = useState(false)
  const [checking, setChecking] = useState(false)
  // Returning from System Settings should never reopen it or request access again.
  useEffect(() => {
    let active = true
    let pending = false
    async function onReturn() {
      if (pending || document.hidden) return
      pending = true
      try {
        await recheck()
        if (active) setChecked(true)
      } catch {
        // The workbench shows connectivity failures and polls until it recovers.
      } finally {
        pending = false
      }
    }
    window.addEventListener('focus', onReturn)
    return () => {
      active = false
      window.removeEventListener('focus', onReturn)
    }
  }, [recheck])

  return (
    <div className="permissionGuide" role="region" aria-label="通知感知授权">
      <div className="permissionTitle">
        <Bell size={18} />
        桌面通知待授权
      </div>
      <p>
        在「系统设置 → 隐私与安全性 → 辅助功能」中，打开
        <strong>{bundled ? ' OpenGod ' : '启动服务的终端应用'}</strong>旁的开关。回到这里会自动检查。
      </p>
      {wechat && (
        <p className="permissionScope">你还开启了微信后台感知。授权后，它也能读取微信会话预览。</p>
      )}
      <div className="permissionActions">
        <button
          className="primary"
          disabled={busy || checking}
          onClick={() => {
            setChecked(false)
            void send('desktop/permission', { action: 'settings' })
          }}
        >
          打开辅助功能设置 <ArrowUpRight size={16} />
        </button>
        <button
          disabled={busy || checking}
          onClick={async () => {
            setChecking(true)
            try {
              setChecked(await send('desktop/check', {}))
            } finally {
              setChecking(false)
            }
          }}
        >
          {checking ? '检查中…' : '我已开启，重新检查'}
        </button>
      </div>
      {checked && <p role="status">还没检测到权限，请确认开启的是当前运行的应用。</p>}
      {bundled && (
        <details>
          <summary>列表里没有 OpenGod？</summary>
          <p>
            点击下方按钮，在访达里找到当前版本。将选中的 OpenGod.app
            拖到「辅助功能」列表，或点列表下的「＋」添加，再打开开关。
          </p>
          <button disabled={busy} onClick={() => send('desktop/permission', { action: 'reveal' })}>
            在访达中显示 OpenGod
          </button>
        </details>
      )}
    </div>
  )
}
