import { chromium } from 'playwright-core'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'og-browser-fixture-')))
const fixture = join(dir, 'fixture-home'),
  root = join(fixture, 'projects', 'demo'),
  history = join(fixture, '.codex/sessions')
mkdirSync(root, { recursive: true })
mkdirSync(history, { recursive: true })
writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
writeFileSync(join(root, 'probe.test.js'), "require('node:assert').equal(1,1)")
writeFileSync(
  join(history, 'rollout-demo.jsonl'),
  JSON.stringify({ type: 'session_meta', payload: { cwd: root, id: 'one' } }) + '\n'
)
const sock = createServer().listen(0, '127.0.0.1')
await once(sock, 'listening')
const port = String((sock.address() as { port: number }).port)
sock.close()
const url = 'http://127.0.0.1:' + port
const proc = spawn(process.execPath, ['server/main.ts'], {
  env: {
    ...process.env,
    OPENGOD_TEST: '1',
    OPENGOD_TEST_PROJECTS: '1',
    OPENGOD_HOME: join(dir, 'store'),
    OPENGOD_INBOX: '',
    PORT: port
  },
  stdio: ['ignore', 'ignore', 'inherit']
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (let j = 0; j < 60; j++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false
      )
    )
      break
    await sleep(100)
  }
  const p = await browser.newPage()
  p.setDefaultTimeout(10000)
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(url)
  const suggestion = p.locator('.projectSuggestion')
  await suggestion.waitFor()
  assert.match(await suggestion.innerText(), /demo/)
  await p.getByLabel('交代目标').fill('看看 demo 里哪儿需要修复')
  await p.getByRole('button', { name: '本地项目', exact: true }).click()
  await p.locator('dialog .autoFind button').waitFor()
  assert.equal(await p.locator('[name=root]').inputValue(), root)
  await p.getByRole('button', { name: '关闭', exact: true }).click()
  await suggestion.locator('summary').click()
  const response = p.waitForResponse((r) => r.url().endsWith('/api/projects/allow'))
  await suggestion.getByText('允许本次修复').click()
  const resp = await response
  assert.equal(resp.status(), 200)
  const toggle = p.getByLabel('从 Agent 历史发现项目')
  await toggle.waitFor()
  const toggled = p.waitForResponse((r) => r.url().endsWith('/api/projects/enable'))
  await toggle.click()
  assert.equal((await toggled).status(), 200)
  await p.locator('.projectActivity details').waitFor({ state: 'detached' })
  await p.reload()
  const { key } = await (await fetch(url + '/api/session')).json()
  const current = await (await fetch(url + '/api/state', { headers: { 'x-opengod': key } })).json()
  assert.equal(current.activity.enabled, false)
  assert.equal(current.activity.rows.length, 0)
  const [scan] = current.patrols
  assert.equal(scan.root, root)
  assert.ok(scan.apply && scan.audit && scan.history && !scan.repeat)
  assert.deepEqual(errors, [])
  console.log('PASS · discovery, matched project, one-time grant, disabling, reload')
} finally {
  await browser.close()
  if (proc.exitCode === null) {
    proc.kill('SIGTERM')
    await once(proc, 'exit')
  }
  rmSync(dir, { recursive: true, force: true })
}
