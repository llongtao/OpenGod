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
const live = process.env.OPENGOD_FLOW_DEMO === '1'
const base = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, ['server/main.ts'], {
  env: {
    ...process.env,
    PORT: String(port),
    OPENGOD_HOME: home,
    OPENGOD_INBOX: '',
    OPENGOD_TEST: '1',
    OPENGOD_TEST_PUBLIC_WEB: '',
    OPENGOD_TEST_FOLLOW_FIXTURE: JSON.stringify({
      action: 'start',
      quote: '有值得看的新展就告诉我',
      id: '',
      query: '摄影 新展览',
      goal: '只关注新公布的摄影展览',
      minutes: 720,
      days: 14
    })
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
  const messages = ['帮我查一下服务器为什么超时', '对了，是 UAT 环境', '昨天晚上开始的', '先不要动配置']
  const capture = async (name: string) => {
    if (!live) return
    mkdirSync('.local/phase2', { recursive: true })
    await p.screenshot({ path: '.local/phase2/' + name + '.png' })
    await sleep(850)
  }
  for (const m of messages) {
    await ask(m)
    assert.equal(await input.inputValue(), '')
    if (live) await sleep(350)
  }
  await p.locator('.reply').filter({ hasText: '模拟回复' }).waitFor()
  assert.equal(await p.locator('.reply').count(), 1)
  assert.deepEqual(await p.locator('.myWords').allTextContents(), messages)
  await capture('messages')
  await input.fill('未发送的草稿')
  const switcher = p.getByRole('button', { name: '切换对话' })
  await switcher.click()
  await p.getByLabel('侧聊名称').fill('设计想法')
  await click('新建侧聊')
  await switcher.filter({ hasText: '设计想法' }).waitFor()
  assert.equal(await input.inputValue(), '')
  assert.equal(await p.locator('.myWords').count(), 0)
  await ask('想一起看看配色')
  await p.locator('.reply').filter({ hasText: '模拟回复' }).waitFor()
  await capture('side')
  await ask('有值得看的新展就告诉我')
  await p.getByText('等你确认公开检索', { exact: false }).waitFor()
  await capture('follow')
  await click('同意持续检索')
  await click('暂停关注')
  await click('恢复关注')
  await click('取消关注')
  await p.locator('.followCard').waitFor({ state: 'hidden' })
  await switcher.click()
  await click('主对话')
  assert.equal(await input.inputValue(), '未发送的草稿')
  assert.deepEqual(await p.locator('.myWords').allTextContents(), messages)
  await p.reload()
  await p.locator('.myWords').first().waitFor()
  assert.equal(await p.locator('.myWords').count(), 4)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.locator('.focusLaunch').click()
  await p.getByText('主动跟进与反思', { exact: true }).waitFor()
  assert.ok(await p.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth))
  await click('关闭')
  await switcher.click()
  await click('设计想法')
  await p.locator('.myWords', { hasText: '想一起看看配色' }).waitFor()
  assert.ok(await p.locator('body').evaluate((d) => d.scrollWidth <= d.clientWidth))
  assert.equal(await p.locator('.myWords').count(), 2)
  assert.deepEqual(errors, [])
  if (live) {
    const v = p.video()!
    await p.close()
    await v.saveAs('.local/phase2/flow.webm')
  }
  console.log('PASS · burst input, sidebar context isolation, draft, reload, mobile')
} finally {
  await browser.close()
  if (server.exitCode === null) {
    server.kill()
    await once(server, 'exit')
  }
  rmSync(home, { recursive: true, force: true })
}
