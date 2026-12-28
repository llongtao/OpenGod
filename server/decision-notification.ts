import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

type Run = (file: string, args: string[], options: { timeout: number }) => Promise<unknown>

export async function notifyDecision(
  platform: NodeJS.Platform = process.platform,
  run: Run = promisify(execFile)
) {
  if (platform !== 'darwin') return
  try {
    await run(
      '/usr/bin/osascript',
      ['-e', 'display notification "有事项待决策，请打开 OpenGod 处理。" with title "OpenGod"'],
      { timeout: 5000 }
    )
  } catch {
    // 系统通知不可用时，决策卡仍可在工作台处理。
  }
}
