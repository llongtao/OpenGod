import { createServer as https, type Server } from 'node:https'
import { createServer as http, type Server as Download, type ServerResponse } from 'node:http'
import { randomBytes, X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { existsSync, readFileSync, writeFileSync, rmSync, renameSync, createReadStream } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hash } from './domain.ts'
import { androidSignal } from './android-signal.ts'
import type { senseHost } from './sense-host.ts'
import type { Signal } from './sense-host.ts'

const random = () => randomBytes(32).toString('hex')
const source = '安卓通知'
const apk = fileURLToPath(new URL('../android/OpenGod.apk', import.meta.url))
const launcher = fileURLToPath(new URL('../../../MacOS/OpenGod', import.meta.url))
function qr(text: string) {
  const mac = process.platform === 'darwin' && existsSync(launcher)
  const image = execFileSync(
    mac ? launcher : '/opt/homebrew/bin/qrencode',
    mac ? ['--android-qr'] : ['-s', '8', '-o', '-'],
    { input: text, stdio: 'pipe', timeout: 6000 }
  )
  if (image.length < 100) throw Error('qr')
  return image.toString('base64')
}
export function addresses() {
  return Object.entries(networkInterfaces())
    .filter(([name]) => /^en\d+$/.test(name))
    .flatMap(([, rows]) =>
      (rows ?? [])
        .filter(
          (r) =>
            !r.internal &&
            r.family === 'IPv4' &&
            /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(r.address)
        )
        .map((r) => r.address)
    )
}
function bind(s: Server | Download, ip: string, port: number) {
  s.maxConnections = 12
  s.requestTimeout = 8000
  s.headersTimeout = 5000
  s.keepAliveTimeout = 1000
  s.setTimeout(10000, (socket) => socket.destroy())
  return new Promise<void>((ok, no) => {
    s.once('error', no)
    s.listen(port, ip, () => ok())
  })
}
function reply(res: ServerResponse, code: number, data: object = {}) {
  res.writeHead(code, {
    'content-type': 'application/json',
    'Cache-Control': 'no-store',
    Connection: 'close'
  })
  res.end(JSON.stringify(data))
}
type Config = { ip: string; cert: string; key: string; auth: string }
type Feed = ReturnType<typeof senseHost>
export function androidBridge(
  home: string,
  feed: Feed,
  allowed: () => boolean,
  options = { ips: addresses, port: 5387, render: qr }
) {
  const file = join(home, 'android-pair.json')
  let connection: Config | undefined, server: Server | undefined, download: Download | undefined
  let offer = '',
    expires = 0,
    error = '',
    busy = false,
    last = 0,
    count = 0,
    lastTest = 0
  let downloadTimeout: NodeJS.Timeout | undefined
  let expiry: NodeJS.Timeout | undefined
  function stopDownload() {
    clearTimeout(downloadTimeout)
    download?.close()
    download?.closeAllConnections()
    download = undefined
  }
  function close() {
    clearTimeout(expiry)
    stopDownload()
    server?.close()
    server?.closeAllConnections()
    server = undefined
    offer = ''
    expires = 0
  }
  function save(config: Config) {
    writeFileSync(file + '.tmp', JSON.stringify(config), { mode: 0o600 })
    renameSync(file + '.tmp', file)
  }
  function forget() {
    close()
    rmSync(file, { force: true })
    connection = undefined
    count = last = lastTest = 0
    error = ''
    feed.clearChat(source)
  }
  function state() {
    return {
      ips: options.ips(),
      ip: connection?.ip,
      paired: !!connection?.auth,
      listening: !!server?.listening,
      expires,
      download: !!download?.listening,
      canDownload: existsSync(apk),
      count,
      last,
      lastTest,
      error
    }
  }
  function accept(f: Signal) {
    const old = feed.port.snapshot().facts
    if (old.some((x) => x.id === f.id)) return false
    const prior = old.filter((x) => x.thread === f.thread).sort((a, b) => b.at - a.at)[0]
    if (prior && (prior.at > f.at || (prior.at === f.at && prior.kind === 'closed'))) return false
    if (f.kind === 'closed' && !prior) return false
    feed.save({ source, syncedAt: Date.now(), scanned: 1, kept: f.kind === 'closed' ? 0 : 1 }, [f])
    count++
    return true
  }
  async function listen(config: Config) {
    const s = https(
      { key: config.key, cert: config.cert, minVersion: 'TLSv1.2', handshakeTimeout: 5000 },
      async (req, res) => {
        try {
          if (
            req.method !== 'POST' ||
            req.headers.origin ||
            req.headers['content-type'] !== 'application/json' ||
            !['/pair', '/event', '/test'].includes(req.url ?? '')
          )
            return reply(res, 404)
          const token = req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
          if (!token) return reply(res, 401)
          const check = () =>
            server === s &&
            connection === config &&
            (req.url === '/pair'
              ? !config.auth && offer === token && Date.now() < expires
              : hash(token) === config.auth)
          if (!check()) return reply(res, 401)
          let raw = ''
          for await (const part of req) {
            raw += part
            if (raw.length > 1024) return reply(res, 413)
          }
          if (!check()) return reply(res, 401)
          if (!allowed()) return reply(res, 409)
          const input = JSON.parse(raw)
          if (req.url === '/pair') {
            const auth = random()
            save({ ...config, auth: hash(auth) })
            config.auth = hash(auth)
            offer = ''
            expires = 0
            clearTimeout(expiry)
            stopDownload()
            return reply(res, 200, { token: auth })
          }
          if (req.url === '/test') {
            lastTest = Date.now()
            return reply(res, 200, { ok: true })
          }
          const f = androidSignal(input, Date.now())
          if (!f) return reply(res, 422)
          const added = accept(f)
          last = Date.now()
          reply(res, 200, { added })
        } catch {
          reply(res, 400)
        }
      }
    )
    server = s
    await bind(s, config.ip, options.port)
    if (server !== s) {
      s.close()
      throw Error()
    }
  }
  async function restore() {
    if (!existsSync(file)) return
    try {
      const c: Config = JSON.parse(readFileSync(file, 'utf8'))
      connection = c
      if (!options.ips().includes(c.ip) || !/^[a-f0-9]{64}$/.test(c.auth)) throw Error()
      await listen(c)
    } catch {
      error = '本机地址已变化或端口不可用，请断开后重新配对'
    }
  }
  async function start(ip: string) {
    if (busy || connection?.auth || !allowed() || !options.ips().includes(ip)) throw Error()
    busy = true
    try {
      close()
      const keyPath = join(home, 'android-key.tmp')
      let cert: string, key: string
      try {
        cert = execFileSync(
          '/usr/bin/openssl',
          [
            'req',
            '-x509',
            '-newkey',
            'rsa:2048',
            '-nodes',
            '-days',
            '825',
            '-subj',
            '/CN=OpenGod',
            '-addext',
            'subjectAltName=IP:' + ip,
            '-keyout',
            keyPath
          ],
          { stdio: 'pipe', encoding: 'utf8', timeout: 8000 }
        )
        key = readFileSync(keyPath, 'utf8')
      } finally {
        rmSync(keyPath, { force: true })
      }
      const c = { ip, key, cert, auth: '' }
      connection = c
      await listen(c)
      if (!allowed()) throw Error()
      offer = random()
      expires = Date.now() + 600000
      error = ''
      const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase()
      const image = options.render(['OG1', ip, options.port, pin, offer].join('|'))
      expiry = setTimeout(() => {
        if (!c.auth && connection === c) {
          close()
          connection = undefined
        }
      }, 600000)
      return { image, expires }
    } catch (e) {
      close()
      connection = undefined
      throw e
    } finally {
      busy = false
    }
  }
  async function install(ip: string) {
    if (!options.ips().includes(ip) || !existsSync(apk) || download || !allowed()) throw Error()
    const path = '/' + random() + '/OpenGod.apk'
    const s = http((req, res) => {
      if (s !== download || !allowed() || req.method !== 'GET' || req.url !== path)
        return reply(res, 404)
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename=OpenGod.apk'
      })
      createReadStream(apk)
        .on('error', () => res.destroy())
        .pipe(res)
    })
    download = s
    try {
      await bind(s, ip, 5388)
      if (download !== s) {
        s.close()
        throw Error()
      }
      downloadTimeout = setTimeout(stopDownload, 600000)
      return { image: options.render('http://' + ip + ':5388' + path), expires: Date.now() + 600000 }
    } catch (e) {
      stopDownload()
      throw e
    }
  }
  return { state, start, install, restore, close, forget, stopDownload }
}
