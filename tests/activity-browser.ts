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
  JSON.stringify({ type: 'session_meta', payload: { cwd: root, id: 'one' } }) + '\n' +
    JSON.stringify({type:'event_msg',payload:{type:'user_message',message:'小镇项目上次出现过连接超时'}})+'\n'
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
  await p.locator('.manualTools summary').click()
  await p.getByRole('button', { name: '本地项目', exact: true }).click()
  await p.locator('dialog .autoFind button').waitFor()
  assert.equal(await p.locator('[name=root]').inputValue(), root)
  await p.getByRole('button', { name: '关闭', exact: true }).click()
  await p.getByLabel('交代目标').fill('看看 demo 为什么连不上')
  await p.getByLabel('交代目标').press('Enter')
  await p.getByRole('button',{name:'允许本次读取'}).waitFor()
  assert.equal(await p.locator('dialog[open]').count(),0)
  await p.getByLabel(/同一版本 30 分钟/).check()
  await p.getByRole('button',{name:'允许 30 分钟'}).click()
  const revoke=p.getByRole('button',{name:'撤销后续读取'})
  await revoke.waitFor()
  await p.getByLabel('交代目标').fill('检查 demo 的连接配置')
  const reused=p.waitForRequest(r=>r.url().endsWith('/api/dialogue'))
  await p.getByLabel('交代目标').press('Enter')
  assert.equal((await reused).postDataJSON().readScope,'reuse')
  await revoke.click()
  await revoke.waitFor({state:'hidden'})
  await p.getByLabel('交代目标').fill('看看 demo 为什么连不上')
  await p.locator('.manualTools summary').click()
  await p.getByRole('button',{name:'只读排查'}).click()
  await p.getByLabel(/允许 Codex 在该项目/).check()
  await p.getByText('查看近期 Codex 发言').click()
  await p.getByLabel('小镇项目上次出现过连接超时').check()
  await p.getByLabel('选择日志').setInputFiles({name:'sample.log',mimeType:'text/plain',
    buffer:Buffer.from('demo.invalid connect timeout secret=hidden\n'.repeat(20))})
  await p.locator('dialog pre').getByText(/建连超时 20 行/).waitFor()
  const sent=p.waitForRequest(r=>r.url().endsWith('/api/dialogue'))
  await p.getByRole('button',{name:'交给 Codex 分析',exact:true}).click()
  const payload=(await sent).postDataJSON()
  assert.equal(payload.mode,'inspect')
  assert.match(payload.inspectProject,/^[a-f0-9]{64}$/)
  assert.match(payload.spec.goal,/小镇项目/)
  assert.doesNotMatch(JSON.stringify(payload),/secret|hidden|demo\.invalid/)
  await p.locator('.turn .reply').filter({hasText:'建连超时 20 行'}).waitFor()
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
