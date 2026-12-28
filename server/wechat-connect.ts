import { z } from 'zod'
import { Availability } from './chat-read.ts'
import { Conflict } from './engine.ts'
import { verifyWeFlow } from './weflow.ts'

type Assistant = {
  prepare(signal: AbortSignal): Promise<string>
  discover(signal: AbortSignal): Promise<number>
}
const entry = z.strictObject({
  token: z
    .string()
    .trim()
    .regex(/^wfi_[A-Za-z0-9_-]{43}$/)
})

// The credential comes only from an explicit paste on the local form. A canceled
// connection cannot replace an existing grant or restart a disabled source.
export function wechatConnect(
  component: Assistant | undefined,
  allowed: () => boolean,
  commit: (grant: { token: string; port: number; bundled: true }) => void,
  verify = verifyWeFlow
) {
  let stage: 'idle' | 'setup' | 'choose' | 'copy' | 'manual' | 'checking' = 'idle'
  let active: AbortController | undefined
  function cancel() {
    active?.abort()
    active = undefined
    stage = 'idle'
  }
  function check() {
    if (!component) throw new Conflict('请从 OpenGod.app 连接微信')
    if (!allowed()) throw new Conflict('请先开启主动发现并恢复调度')
    if (stage === 'checking') throw new Conflict('正在验证授权')
    return component
  }
  function begin(input: unknown) {
    z.strictObject({}).parse(input)
    const service = check()
    cancel()
    const c = (active = new AbortController())
    stage = 'setup'
    void service
      .prepare(c.signal)
      .then((result) => {
        if (!c.signal.aborted) stage = result === 'choose' || result === 'copy' ? result : 'manual'
      })
      .catch(() => {
        if (!c.signal.aborted) stage = 'manual'
      })
  }
  async function finish(input: unknown) {
    const service = check()
    const parsed = entry.safeParse(input)
    if (!parsed.success) throw new Conflict('请粘贴创建授权后复制的应用凭据')
    cancel()
    const c = (active = new AbortController())
    stage = 'checking'
    try {
      const port = await service.discover(c.signal)
      c.signal.throwIfAborted()
      const grant = { port, token: parsed.data.token }
      await verify(grant, c.signal)
      if (!allowed() || c.signal.aborted) throw new Conflict('连接已取消')
      commit({ ...grant, bundled: true })
      cancel()
    } catch (e) {
      if (c.signal.aborted) throw new Conflict('连接已取消')
      stage = 'manual'
      throw new Conflict(e instanceof Availability ? e.message : '请检查本机服务和授权后重试')
    }
  }
  return { begin, finish, cancel, state: () => stage }
}
