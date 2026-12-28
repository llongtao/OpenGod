// WeFlow-Lite integration.result.v1. Only the user's scoped local application grant.
import { request } from 'node:http'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { hash } from './domain.ts'
import { Availability, type Batch } from './chat-read.ts'
import type { ChatMessage } from './chat-perception.ts'

const grant = z.strictObject({
  port: z.number().int().min(1024).max(65535),
  token: z
    .string()
    .trim()
    .regex(/^wfi_[A-Za-z0-9_-]{43}$/)
})
const storedGrant = grant.extend({ bundled: z.boolean().optional() })
type Grant = z.infer<typeof grant>
const invalid = () => new Availability('微信连接返回的格式不兼容，暂不推断')
const page = z.object({
  schema: z.literal('weflow-lite.integration.result.v1'),
  operation: z.string(),
  data: z.object({
    items: z.array(z.record(z.string(), z.unknown())).max(200),
    nextCursor: z.string().max(16384).optional()
  })
})
type Operation = 'accounts.list' | 'conversations.list' | 'messages.list'

// No proxy, redirects, URL parameters, remote hosts or raw response logging.
async function transport(config: Grant, signal: AbortSignal, operation?: Operation, input?: object) {
  const value = await new Promise<unknown>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: config.port,
        method: operation ? 'POST' : 'GET',
        path: operation ? '/v1/query' : '/v1/capabilities',
        signal,
        agent: false,
        headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' }
      },
      (res) => {
        res.on('error', reject)
        if (res.statusCode !== 200) {
          const status = res.statusCode
          reject(
            new Availability(
              status === 401
                ? '应用授权无效或已过期'
                : status === 403
                  ? '请检查微信只读范围和近七天的时间授权'
                  : status === 429
                    ? '微信连接暂时限流，稍后自动重试'
                    : '微信连接接口不可用，请检查账号与集成中心'
            )
          )
          res.destroy()
          return
        }
        let size = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 1100000) {
            reject(invalid())
            res.destroy()
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch {
            reject(invalid())
          }
        })
      }
    )
    req.on('error', reject)
    req.end(operation ? JSON.stringify({ operation, input }) : undefined)
  })
  return value
}
export async function verifyWeFlow(settings: unknown, abort: AbortSignal) {
  const config = grant.parse(settings)
  const signal = AbortSignal.any([abort, AbortSignal.timeout(12000)])
  const result = z
    .object({
      version: z.literal('1'),
      capabilities: z.array(z.object({ operation: z.string(), available: z.boolean() }))
    })
    .safeParse(await transport(config, signal))
  if (!result.success) throw invalid()
  const caps = result.data.capabilities
  if (
    caps.length !== 3 ||
    !['accounts.list', 'conversations.list', 'messages.list'].every((op) =>
      caps.some((c) => c.operation === op && c.available)
    )
  )
    throw new Availability('请只勾选授权账号信息、会话列表和消息分页，并确认当前账号可用')
  await authorizedRooms(config, signal)
}
async function query(config: Grant, signal: AbortSignal, operation: Operation, input: object) {
  const value = await transport(config, signal, operation, input)
  const r = page.safeParse(value)
  if (!r.success || r.data.operation !== operation) throw invalid()
  return r.data.data
}
const id = (v: unknown) => (typeof v === 'string' && v.trim() && v.length <= 1024 ? v : '')
export async function readWeFlow(settings: unknown, now: number, abort: AbortSignal): Promise<Batch> {
  const config = grant.parse(settings)
  const signal = AbortSignal.any([abort, AbortSignal.timeout(45000)])
  const { rooms, account } = await authorizedRooms(config, signal)
  let partial = false,
    unknown = 0,
    scanned = 0,
    cursor = ''
  const messages = new Map<string, ChatMessage>()
  for (const conversationId of rooms) {
    const thread = hash(JSON.stringify(['weflow', account, conversationId]))
    // Re-read recent context to match receipts with earlier promises without persisting body text.
    // The upstream pages oldest-first. Narrow busy chats instead of acting on stale partial pages.
    for (const windowMs of [604800000, 86400000, 3600000]) {
      const startTimeUnixMs = now - windowMs
      const rows: Record<string, unknown>[] = []
      cursor = ''
      for (let n = 0; n < 3; n++) {
        const r = await query(config, signal, 'messages.list', {
          conversationId,
          startTimeUnixMs,
          endTimeUnixMs: now,
          limit: 100,
          cursor
        })
        rows.push(...r.items)
        cursor = r.nextCursor || ''
        if (!cursor) break
      }
      if (cursor) {
        partial = true
        continue
      }
      scanned += rows.length
      for (const row of rows) {
        if (row.conversationId !== conversationId) throw invalid()
        if (!['text', '1', 1].includes(row.kind as string | number)) continue
        const at = Number(row.sentAtUnixMs)
        if (!Number.isSafeInteger(at) || at < startTimeUnixMs || at > now || !id(row.id)) throw invalid()
        if (row.direction !== 1 && row.direction !== 2) {
          unknown++
          continue
        }
        if (typeof row.text !== 'string' || !row.text.trim() || row.text.length > 2400) continue
        const key = hash(thread + ':' + id(row.id))
        messages.set(key, {
          id: key,
          thread,
          at,
          text: row.text.trim(),
          sender: row.direction === 2 ? 'me' : 'other',
          direct: true,
          mentioned: false
        })
      }
      break
    }
  }
  return { messages: [...messages.values()], scanned, partial, unknown }
}

async function authorizedRooms(config: Grant, signal: AbortSignal) {
  const accounts = await query(config, signal, 'accounts.list', {})
  const account = id(accounts.items[0]?.id)
  if (!account || accounts.items.length !== 1 || accounts.items[0].ready !== true)
    throw new Availability('微信账号尚未就绪')
  const rooms = new Set<string>()
  let cursor = ''
  for (let n = 0; n < 10; n++) {
    const r = await query(config, signal, 'conversations.list', { limit: 200, cursor })
    for (const room of r.items) if (room.kind === 1 && id(room.id)) rooms.add(id(room.id))
    cursor = r.nextCursor || ''
    if (!cursor) break
  }
  if (cursor || rooms.size > 12) throw new Availability('请缩小微信授权范围，最多 12 个单聊')
  if (!rooms.size) throw new Availability('没有可用的授权单聊')
  return { rooms, account }
}

export function weflowConnection(
  home: string,
  component?: { ensure(port: number, signal: AbortSignal): Promise<void> }
) {
  const file = join(home, 'weflow-auth.json')
  return {
    configured: () => existsSync(file),
    save(input: unknown) {
      const data = storedGrant.parse(input)
      if (data.bundled && !component) throw new Availability('当前版本没有内置微信组件')
      const tmp = file + '.' + randomUUID()
      try {
        writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
        renameSync(tmp, file)
      } finally {
        rmSync(tmp, { force: true })
      }
    },
    remove() {
      rmSync(file, { force: true })
    },
    async read(now: number, signal: AbortSignal) {
      let config: z.infer<typeof storedGrant>
      try {
        const stat = lstatSync(file)
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size > 1024 ||
          (process.platform !== 'win32' && stat.mode & 0o077)
        )
          throw Error()
        config = storedGrant.parse(JSON.parse(readFileSync(file, 'utf8')))
      } catch {
        throw new Availability('等待连接微信授权')
      }
      try {
        const { bundled, ...connection } = config
        if (bundled) {
          if (!component) throw new Availability('请通过 OpenGod.app 启动内置微信组件')
          await component.ensure(connection.port, signal)
        }
        signal.throwIfAborted()
        return await readWeFlow(connection, now, signal)
      } catch (err) {
        if (err instanceof Availability) throw err
        throw new Availability('未连上微信本机服务，稍后自动重试')
      }
    }
  }
}
