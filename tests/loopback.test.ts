import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { weflowConnection } from '../server/weflow.ts'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { chatHost } from '../server/chat-host.ts'

test('WeFlow 仅查询获准单聊，轮询不重复立项，回执自动闭环，凭据和正文不进入状态', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'opengod-weflow-'))
  const token = 'wfi_' + randomBytes(32).toString('base64url')
  const start = Date.now()
  let now = start,
    reply = false,
    mode = 200,
    queries = 0
  const room = 'private-demo'
  const row = {
    id: 'm1',
    conversationId: room,
    sentAtUnixMs: String(start - 1000),
    direction: 2,
    text: '我明天把安装包发给你',
    kind: 'text'
  }
  const http = createServer(async (req, res) => {
    queries++
    assert.equal(req.url, '/v1/query')
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.authorization, 'Bearer ' + token)
    let body = ''
    for await (const chunk of req) body += chunk
    const { operation, input } = JSON.parse(body)
    if (mode !== 200) {
      res.writeHead(mode, { Location: '/wrong' })
      return res.end('sensitive-response')
    }
    const send = (items: unknown[], nextCursor = '') =>
      res.end(
        JSON.stringify({
          schema: 'weflow-lite.integration.result.v1',
          operation,
          data: { items, nextCursor }
        })
      )
    if (operation === 'accounts.list') return send([{ id: 'acct-demo', ready: true }])
    if (operation === 'conversations.list')
      return input.cursor ? send([{ id: room, kind: 1 }]) : send([{ id: 'group', kind: 2 }], 'p2')
    assert.equal(operation, 'messages.list')
    assert.equal(input.conversationId, room)
    assert.equal(input.endTimeUnixMs, now)
    if (!input.cursor)
      return send([row, { ...row, id: 'm2', direction: 0 }, { ...row, id: 'm3', kind: 'image' }], 'more')
    return send(
      reply
        ? [row, { ...row, id: 'm4', direction: 1, text: '已收到安装包', sentAtUnixMs: String(now) }]
        : [row]
    )
  }).listen(0, '127.0.0.1')
  await once(http, 'listening')
  const port = (http.address() as { port: number }).port
  const e = new Engine(':memory:', {} as never)
  e.now = () => now
  const feed = senseHost(e),
    s = new Sense(feed.port),
    w = weflowConnection(home)
  const h = chatHost(e, s, feed, (_, at, signal) => w.read(at, signal))
  t.after(() => {
    h.close()
    e.db.close()
    http.close()
    rmSync(home, { recursive: true, force: true })
  })
  const source = '微信自动同步'
  assert.throws(() => w.save({ port, token, url: 'https://invalid.test' }))
  w.save({ port, token })
  if (process.platform !== 'win32')
    assert.equal(statSync(join(home, 'weflow-auth.json')).mode & 0o777, 0o600)
  h.enable({ source, enabled: true })
  s.enable(true)
  await h.check(source)
  s.tick()
  assert.equal(s.state().items[0]?.kind, 'pledge')
  assert.equal(queries, 5)
  now += 299999
  h.tick()
  assert.equal(h.state().find((r) => r.source === source)?.scanned, 4)
  await h.check(source)
  s.tick()
  assert.equal(e.list().length, 1)
  reply = true
  now += 300000
  h.tick()
  for (let i = 0; i < 150 && h.state().some((r) => r.status === '检查中'); i++)
    await new Promise((r) => setTimeout(r, 10))
  s.tick()
  assert.equal(s.state().items.length, 0)
  assert.equal(queries, 15)
  mode = 302
  await h.check(source)
  assert.equal(queries, 16)
  mode = 401
  await h.check(source)
  assert.match(h.state().find((r) => r.source === source)!.status, /过期/)
  const snapshot = JSON.stringify([h.state(), e.list(), feed.port.snapshot(), s.state()])
  assert.ok(!snapshot.includes(token))
  assert.doesNotMatch(snapshot, /private-demo|acct-demo|我明天把安装包发给你|sensitive-response/)
  w.remove()
  await assert.rejects(w.read(now, new AbortController().signal), /等待连接/)
})

test('随包连接丢失组件或端口归属不匹配时，不向其他进程发送授权', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'opengod-weflow-bundle-'))
  let attempts = 0,
    checks = 0
  const service = createServer((_, res) => {
    attempts++
    res.writeHead(401)
    res.end()
  }).listen(0, '127.0.0.1')
  await once(service, 'listening')
  t.after(() => {
    service.close()
    rmSync(home, { recursive: true, force: true })
  })
  const config = {
    port: (service.address() as { port: number }).port,
    token: 'wfi_' + randomBytes(32).toString('base64url'),
    bundled: true
  }
  const plain = weflowConnection(home)
  assert.throws(() => plain.save(config), /没有内置/)
  const component = weflowConnection(home, {
    async ensure(port) {
      assert.equal(port, config.port)
      checks++
      throw Error('unknown process')
    }
  })
  component.save(config)
  const signal = new AbortController().signal
  await assert.rejects(plain.read(Date.now(), signal), /OpenGod.app/)
  await assert.rejects(component.read(Date.now(), signal), /未连上/)
  assert.equal(checks, 1)
  assert.equal(attempts, 0)
  component.remove()
})

import { wechatConnect } from '../server/wechat-connect.ts'
const input = () => ({ token: 'wfi_' + randomBytes(32).toString('base64url') })
test('微信连接只接受验证后的最小授权，错误授权不覆盖原连接', async (t) => {
  const accepted = input()
  let broader = true,
    closed = false
  const http = createServer(async (req, res) => {
    const send = (data: object) => res.end(JSON.stringify(data))
    if (req.headers.authorization !== 'Bearer ' + accepted.token) {
      res.writeHead(401)
      return res.end()
    }
    if (req.url === '/v1/capabilities' && req.method === 'GET')
      return send({
        version: '1',
        capabilities: [
          'accounts.list',
          'conversations.list',
          'messages.list',
          ...(broader ? ['exports.start'] : [])
        ].map((operation) => ({ operation, available: true }))
      })
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { operation } = JSON.parse(raw)
    return send({
      schema: 'weflow-lite.integration.result.v1',
      operation,
      data: {
        items:
          operation === 'accounts.list'
            ? [{ id: 'fake', ready: true }]
            : closed
              ? []
              : [{ id: 'example', kind: 1 }]
      }
    })
  }).listen(0, '127.0.0.1')
  t.after(() => http.close())
  await once(http, 'listening')
  const port = (http.address() as { port: number }).port
  let committed = 0
  const wx = wechatConnect(
    {
      async prepare() {
        return 'choose'
      },
      async discover() {
        return port
      }
    },
    () => true,
    (g) => {
      assert.equal(g.bundled, true)
      assert.equal(g.port, port)
      assert.ok(g.token === accepted.token)
      committed++
    }
  )
  wx.begin({})
  await Promise.resolve()
  assert.equal(wx.state(), 'choose')
  await assert.rejects(wx.finish({ token: 'invalid' }), /粘贴/)
  await assert.rejects(wx.finish(input()), /过期/)
  await assert.rejects(wx.finish(accepted), /只勾选/)
  broader = false
  closed = true
  await assert.rejects(wx.finish(accepted), /单聊/)
  closed = false
  assert.equal(committed, 0)
  await wx.finish(accepted)
  assert.equal(committed, 1)
  assert.equal(wx.state(), 'idle')
})
