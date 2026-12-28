import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { androidBridge } from '../server/android-bridge.ts'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { hash } from '../server/domain.ts'
test('安卓通知 · 配对单次使用、停用、恢复、去重、闭环和撤销授权', async (t) => {
  const e = new Engine(':memory:', {} as never),
    f = senseHost(e),
    s = new Sense(f.port)
  const home = mkdtempSync(join(tmpdir(), 'og-bridge-'))
  const ip = '127.0.0.1',
    port = 54321
  const create = () =>
    androidBridge(home, f, () => s.isEnabled(), { ips: () => [ip], port, render: (text) => text })
  let bridge = create()
  t.after(() => {
    bridge.close()
    e.db.close()
    rmSync(home, { recursive: true, force: true })
  })
  await assert.rejects(bridge.start(ip))
  s.enable(true)
  await assert.rejects(bridge.start('0.0.0.0'))
  const { image } = await bridge.start(ip)
  const [, , , pin, secret] = image.split('|')
  const post = (path: string, token: string, data: object = {}) =>
    new Promise<{ code: number; data: any }>((ok, no) => {
      const r = request(
        {
          hostname: ip,
          port,
          path,
          method: 'POST',
          agent: false,
          rejectUnauthorized: false,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }
        },
        (res) => {
          let result = ''
          res.on('data', (b) => (result += b))
          res.on('end', () => ok({ code: res.statusCode!, data: JSON.parse(result) }))
        }
      )
      r.on('error', no)
      r.on('socket', (socket) =>
        socket.once('secureConnect', () => {
          if (
            (socket as import('node:tls').TLSSocket)
              .getPeerX509Certificate()
              ?.fingerprint256.replaceAll(':', '')
              .toLowerCase() !== pin
          ) {
            no(Error('pin mismatch'))
            r.destroy()
            return
          }
          r.end(JSON.stringify(data))
        })
      )
    })
  assert.equal((await post('/api/state', secret)).code, 404)
  assert.equal((await post('/pair', hash('wrong'))).code, 401)
  const {
    data: { token }
  } = await post('/pair', secret)
  assert.ok(token)
  assert.equal((await post('/pair', secret)).code, 401)
  assert.equal((await post('/event', secret)).code, 401)
  const file = join(home, 'android-pair.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.ok(!readFileSync(file, 'utf8').includes(token))
  assert.ok(!JSON.stringify(bridge.state()).includes(secret))
  assert.equal((await post('/test', token)).code, 200)
  assert.equal(e.list().length, 0)
  const event = {
    app: 'parcel',
    kind: 'pickup',
    id: hash('first'),
    thread: hash('one'),
    at: Date.now() - 500
  }
  assert.equal((await post('/event', token, { ...event, text: 'hello' })).code, 422)
  s.enable(false)
  assert.equal((await post('/event', token, event)).code, 409)
  s.enable(true)
  assert.ok((await post('/event', token, event)).data.added)
  s.tick()
  assert.equal(e.list().length, 1)
  bridge.close()
  bridge = create()
  await bridge.restore()
  assert.ok(bridge.state().listening)
  assert.equal((await post('/event', token, event)).data.added, false)
  s.tick()
  assert.equal(e.list().length, 1)
  assert.equal(
    (await post('/event', token, { ...event, id: hash('done'), kind: 'delivered', at: Date.now() })).data
      .added,
    true
  )
  assert.equal(s.state().items.length, 0)
  bridge.forget()
  assert.equal(f.port.snapshot().facts.length, 0)
  assert.equal(bridge.state().paired, false)
  await assert.rejects(post('/event', token, event))
})
