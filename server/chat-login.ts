import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { Conflict } from './engine.ts'
import { lark, ding } from './chat-read.ts'

const run = promisify(execFile)
const scope =
  'search:message im:message.p2p_msg:get_as_user im:message.group_msg:get_as_user im:chat:read'
const login = z.strictObject({ source: z.enum(['飞书', '钉钉']), step: z.enum(['begin', 'finish']) })
// Explicit UI actions only. No automatic OAuth, no application secrets or device credentials in state.
export function chatLogin(refresh: (s: '飞书' | '钉钉') => void, test: boolean) {
  let pending: { code: string; expires: number } | undefined
  const active = new Map<string, AbortController>()
  function close(source?: string) {
    for (const [name, c] of active) if (!source || name === source) c.abort()
    if (!source || source === '飞书') pending = undefined
  }
  async function execute(input: unknown) {
    const { source, step } = login.parse(input)
    if (test || active.has(source)) throw new Conflict('目前不能重复发起授权')
    const ac = new AbortController()
    active.set(source, ac)
    const opts = { timeout: 150000, maxBuffer: 262144, signal: ac.signal, encoding: 'utf8' as const }
    try {
      if (source === '钉钉') {
        if (step !== 'begin') throw new Conflict('请选择登录钉钉')
        await run(ding, ['auth', 'login', '--format', 'json'], opts)
      } else if (step === 'begin') {
        pending = undefined
        const dir = await mkdtemp(join(tmpdir(), 'opengod-lark-'))
        try {
          const response = JSON.parse(
            (
              await run(lark, ['auth', 'login', '--scope', scope, '--no-wait', '--json'], {
                ...opts,
                cwd: dir,
                timeout: 30000
              })
            ).stdout
          )
          const url = new URL(response.verification_url)
          if (
            !/^(?:[\w-]+\.)*(feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
            url.protocol !== 'https:' ||
            !response.device_code
          )
            throw Error()
          await run(lark, ['auth', 'qrcode', response.verification_url, '--output', 'login.png'], {
            ...opts,
            cwd: dir
          })
          const png = await readFile(join(dir, 'login.png'), 'base64')
          if (ac.signal.aborted) throw Error()
          const expires = Date.now() + Math.min(900, Number(response.expires_in) || 300) * 1000
          pending = { code: response.device_code, expires }
          return { url: response.verification_url, png, expires }
        } finally {
          await rm(dir, { force: true, recursive: true })
        }
      } else {
        if (!pending || Date.now() >= pending.expires) throw new Conflict('请重新发起飞书授权')
        const code = pending.code
        pending = undefined
        await run(lark, ['auth', 'login', '--device-code', code, '--json'], opts)
      }
      if (!ac.signal.aborted) refresh(source)
      return { ok: true }
    } catch (e) {
      if (e instanceof Conflict) throw e
      throw new Conflict(source + '授权未完成，请检查账号、应用权限与网络。')
    } finally {
      active.delete(source)
    }
  }
  return { execute, close }
}
