import { execFile } from 'node:child_process'
import { statSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { Availability } from './chat-read.ts'

const run = promisify(execFile)

// Absolute, package-relative entry points only. No path, command or URL from the browser.
export function bundledWeFlow() {
  if (process.platform !== 'darwin') return
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const app = join(root, 'Helpers', 'WeFlow-Lite.app')
  const launcher = join(root, 'MacOS', 'OpenGod')
  try {
    if (
      process.execPath !== join(root, 'Helpers', 'node') ||
      realpathSync(app) !== app ||
      !statSync(launcher).isFile() ||
      !statSync(join(app, 'Contents', 'MacOS', 'WeFlow-Lite')).isFile()
    )
      return
  } catch {
    return
  }
  let started = false
  async function active(port: number, signal: AbortSignal) {
    try {
      await run(launcher, ['--verify-listener', String(port)], { timeout: 4000, signal })
      return true
    } catch {
      return false
    }
  }
  return {
    async prepare(signal: AbortSignal) {
      await run('/usr/bin/open', [app], { signal, timeout: 12000 })
      started = true
      return (await run(launcher, ['--prepare-wechat'], { signal, timeout: 185000 })).stdout.trim()
    },
    async discover(signal: AbortSignal) {
      try {
        const port = Number(
          (await run(launcher, ['--wechat-port'], { timeout: 5000, signal })).stdout.trim()
        )
        if (Number.isInteger(port) && port >= 1024 && port <= 65535) return port
      } catch {
        signal.throwIfAborted()
      }
      throw new Availability('请在授权窗口开启本机服务，然后重新粘贴授权')
    },
    async open() {
      await run('/usr/bin/open', [app], { timeout: 12000 })
      started = true
    },
    async ensure(port: number, signal: AbortSignal) {
      if (await active(port, signal)) return
      signal.throwIfAborted()
      if (!started) {
        started = true
        try {
          await run('/usr/bin/open', ['-g', '-j', app], { timeout: 12000, signal })
          for (let n = 0; n < 12; n++) {
            await delay(800, undefined, { signal })
            if (await active(port, signal)) return
          }
        } catch {
          signal.throwIfAborted()
        }
      }
      throw new Availability('内置微信组件未就绪，请确认已开启本机服务且端口一致')
    }
  }
}
