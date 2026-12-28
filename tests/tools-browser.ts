import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = (socket.address() as { port: number }).port
socket.close()
const home = mkdtempSync(join(tmpdir(), 'opengod-browser-'))
const live = process.env.OPENGOD_LIVE_DEMO === '1'
const base = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, ['server/main.ts'], {
  env: {
    ...process.env,
    PORT: String(port),
    OPENGOD_HOME: home,
    OPENGOD_INBOX: '',
    OPENGOD_TEST: '1',
    OPENGOD_TEST_PUBLIC_WEB: live ? '1' : ''
  },
  stdio: ['ignore', 'pipe', 'inherit']
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (let n = 0; n < 50; n++) {
    if (
      await fetch(base).then(
        (r) => r.ok,
        () => false
      )
    )
      break
    await sleep(100)
  }
  assert.equal((await fetch(base + '/api/state')).status, 403)
  const { key } = await (await fetch(base + '/api/session')).json()
  assert.equal(
    (
      await fetch(base + '/api/sample', {
        method: 'POST',
        headers: { origin: 'https://example.com', 'x-opengod': key }
      })
    ).status,
    403
  )
  const p = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    recordVideo: live ? { dir: home, size: { width: 1280, height: 800 } } : undefined
  })
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url())
  })
  p.setDefaultTimeout(30000)
  const click = (name: string) => p.getByRole('button', { name, exact: true }).first().click()
  await p.goto(base)
  await p.getByLabel('交代目标').waitFor()
  const input = p.getByLabel('交代目标')
  const ask = async (text: string) => {
    await input.fill(text)
    await input.press('Enter')
  }
  assert.equal(await p.locator('.manualTools[open]').count(), 0)
  const goal = '可以帮我查一下github热榜吗'
  await input.fill(goal)
  if (live) await sleep(800)
  await input.press('Enter')
  if (live) {
    const result = p.locator('.reply a')
    await result.first().waitFor()
    assert.match((await result.first().getAttribute('href')) ?? '', /^https:\/\/github.com\/trending/)
    assert.ok((await result.count()) > 2)
    mkdirSync('.local/phase1', { recursive: true })
    await sleep(650)
    await p.screenshot({ path: '.local/phase1/trending.png' })
    console.log('LIVE · repos', (await result.count()) - 1)
    await sleep(1800)
    await p.mouse.move(620, 400)
    await p.mouse.wheel(0, 480)
    await sleep(1300)
    await ask('请概括 https://github.com/openai/codex')
    await p.getByRole('link', { name: '查看原网页' }).waitFor()
  } else {
    await p.locator('.reply').filter({ hasText: '模拟回复' }).waitFor()
    const state = await (await fetch(base + '/api/state', { headers: { 'x-opengod': key } })).json()
    assert.equal(state.messages[0].thread.lookup.kind, 'trending')
  }
  await p
    .getByLabel('选择文本附件')
    .setInputFiles({
      name: 'sample.log',
      mimeType: 'text/plain',
      buffer: Buffer.from('connect timeout secret=redacted\n'.repeat(20))
    })
  await p.locator('.grantOnce').waitFor()
  await ask('看看这份日志')
  await p.locator('.reply').filter({ hasText: '建连超时 20 行' }).waitFor()
  assert.doesNotMatch(await p.locator('.talkHistory').innerText(), /redacted/)
  await p
    .getByLabel('选择文本附件')
    .setInputFiles({ name: 'sample.md', mimeType: 'text/plain', buffer: Buffer.from('示意文件内容') })
  await p.locator('.grantOnce').waitFor()
  await ask('帮我概括')
  await p.locator('.reply').filter({ hasText: '示意文件内容' }).waitFor()
  await p.setViewportSize({ width: 390, height: 844 })
  assert.ok(await p.locator('body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(errors, [])
  if (live) {
    const video = p.video()!
    await p.close()
    await video.saveAs('.local/phase1/demo.webm')
  }
  console.log('PASS · automatic lookup, text and local log attachments')
} finally {
  await browser.close()
  if (server.exitCode === null) {
    server.kill()
    await once(server, 'exit')
  }
  rmSync(home, { recursive: true, force: true })
}
