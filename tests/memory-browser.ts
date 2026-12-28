import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const selected = '用户正在做一本记录老街小店的摄影集'
const personal = '你正在做一本记录老街小店的摄影集'
const skipped = '用户喜欢在清晨沿河散步'
const sensitive = '用户的测试密码是 fake-password'
const summary = `## User Profile
- ${selected}
- ${sensitive}

## User preferences
- ${skipped}
`
const socket = createServer().listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = String((socket.address() as { port: number }).port)
socket.close()
const url = 'http://127.0.0.1:' + port
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const home = mkdtempSync(join(tmpdir(), 'opengod-first-meeting-'))
const memories = join(home, '.codex', 'memories')
const file = join(memories, 'memory_summary.md')
mkdirSync(memories, { recursive: true })
writeFileSync(file, summary)
const server = spawn(process.execPath, ['server/main.ts'], {
  env: {
    ...process.env,
    PORT: port,
    OPENGOD_TEST: '1',
    OPENGOD_TEST_PROJECTS: '',
    OPENGOD_HOME: home,
    OPENGOD_INBOX: ''
  },
  stdio: ['ignore', 'ignore', 'inherit']
})
try {
  for (let n = 0; n < 60; n++) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false
      )
    )
      break
    await sleep(100)
  }
  const { key } = await (await fetch(url + '/api/session')).json()
  const state = async () => (await fetch(url + '/api/state', { headers: { 'x-opengod': key } })).json()
  const post = (action: 'preview' | 'import', body: unknown) =>
    fetch(url + '/api/memory/' + action, {
      method: 'POST',
      headers: { origin: url, 'x-opengod': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })
  const initial = await state()
  assert.deepEqual(initial.memory.agents, ['Codex'])
  for (const text of [selected, skipped, sensitive]) assert.ok(!JSON.stringify(initial).includes(text))

  assert.equal((await post('preview', { path: 'other.md' })).status, 400)
  const { scope, candidates } = await (await post('preview', {})).json()
  const chosen = candidates.find((row: { text: string }) => row.text === selected)
  assert.ok(chosen)
  writeFileSync(file, summary.replace(selected, '用户正在编写摄影教程'))
  assert.equal((await post('import', { scope, ids: [chosen.id] })).status, 409)
  assert.deepEqual((await state()).memory.preferences, [])
  writeFileSync(file, summary)

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(10000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push(response.url())
  })
  const capture = async (name: string) => {
    if (process.env.OPENGOD_DIALOGUE_PREVIEW !== '1') return
    const folder = '.local/paper'
    mkdirSync(folder, { recursive: true })
    await page.screenshot({ path: join(folder, name + '.png') })
  }
  const greeting = page.locator('.greeting')
  const dialog = page.locator('dialog[open]')
  const preview = '预览 Codex 记忆'
  const primary = dialog.getByRole('checkbox', { name: new RegExp(selected) })
  const secondary = dialog.getByRole('checkbox', { name: new RegExp(skipped) })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const ask = async (message: string, expected: string) => {
    const input = page.getByLabel('交代目标')
    await input.fill(message)
    await input.press('Enter')
    await page.locator('.turn .reply').filter({ hasText: expected }).waitFor()
  }

  await page.goto(url)
  await greeting.getByRole('heading', { name: '与神对话' }).waitFor()
  await capture('home')
  await button(preview).click()
  await primary.waitFor()
  assert.equal(await primary.isChecked(), false)
  assert.equal(await secondary.isChecked(), false)
  assert.ok(!(await dialog.innerText()).includes('fake-password'))
  await secondary.check()
  await button('关闭').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual((await state()).memory.preferences, [])

  await button(preview).click()
  await primary.check()
  assert.equal(await secondary.isChecked(), false)
  await capture('preview')
  await button('记住选中的 1 条').click()
  await dialog.waitFor({ state: 'hidden' })
  await button('记忆 · 1').waitFor()
  await page.reload()
  await greeting.waitFor()
  assert.doesNotMatch(await greeting.innerText(), /老街|你了解我吗/)
  await capture('known')
  const known = await state()
  assert.equal(known.memory.preferences.length, 1)
  assert.equal(known.memory.preferences[0].text, selected)
  assert.ok(!JSON.stringify(known).includes(skipped))
  assert.equal(known.messages.length, 0)
  assert.equal(known.items.length, 0)

  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await greeting.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await capture('mobile')
  await button('记忆 · 1').click()
  await dialog.locator('.fact').filter({ hasText: selected }).filter({ hasText: 'Codex' }).waitFor()
  await dialog.getByRole('button', { name: preview, exact: true }).click()
  await secondary.waitFor()
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('关闭').click()
  await dialog.waitFor({ state: 'hidden' })

  await button('记忆 · 1').click()
  const enabled = dialog.getByRole('checkbox', { name: '自动学习并使用长期记忆' })
  await enabled.click()
  await page.locator('.memoryButton', { hasText: '已停用' }).waitFor()
  assert.equal((await post('preview', {})).status, 409)
  assert.equal((await post('import', { scope, ids: [chosen.id] })).status, 409)
  assert.ok(!(await greeting.innerText()).includes(personal))
  assert.equal(await dialog.getByRole('button', { name: preview }).count(), 0)
  await enabled.click()
  await page.locator('.memoryButton', { hasText: '记忆 · 1' }).waitFor()
  await button('回到对话').click()
  await ask('你了解我吗？', selected)
  assert.ok(!(await page.locator('.talkHistory').innerText()).includes(skipped))

  await button('记忆 · 1').click()
  await button('修改').click()
  await dialog.getByLabel('长期记忆', { exact: true }).fill('用户改为记录老街的四季')
  await button('更新记忆').click()
  await dialog.locator('.fact', { hasText: '用户改为记录老街的四季' }).waitFor()
  await button('遗忘').click()
  await dialog.getByText('0 条记忆').waitFor()
  await page.reload()
  await button('记忆 · 0').waitFor()
  assert.deepEqual((await state()).memory.preferences, [])
  await ask('你了解我吗', '模拟回复 你了解我吗')
  assert.equal(await button(preview).count(), 0)
  await button('记忆 · 0').click()
  await button(preview).click()
  await secondary.check()
  await button('记住选中的 1 条').click()
  await dialog.waitFor({ state: 'hidden' })
  await button('记忆 · 1').waitFor()
  await ask('说说上次的事', skipped)
  assert.equal(readFileSync(file, 'utf8'), summary)
  await page.setViewportSize({width:1280,height:800})
  await button('记忆星图').click()
  await button('最近调取').click()
  await dialog.locator('.atlasDetail h2').getByText(skipped).waitFor()
  await button('返回全部').click()
  await button('修改').click()
  await dialog.getByLabel('编辑这条记忆').fill('用户喜欢在清晨拍照')
  await button('保存修改').click()
  await button('时间长河').click()
  await dialog.locator('.river').getByText(skipped).waitFor()
  await button('记忆档案').click()
  await button('停用').click()
  await button('恢复使用').click()
  await button('停用').waitFor()
  await page.setViewportSize({width:390,height:844})
  await button('星空').click()
  await button('自动旋转').click()
  await button('暂停旋转').click()
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth))
  await button('遗忘').click()
  await button('确认遗忘').click()
  await dialog.getByText('这里还没有记忆').waitFor()
  await button('关闭星图').click()
  assert.deepEqual(errors, [])
  console.log('PASS · first meeting, local preview, opt-in, reload, mobile, dialogue, edit and forget')
} finally {
  await browser.close()
  if (server.exitCode === null) {
    server.kill('SIGTERM')
    await once(server, 'exit')
  }
  rmSync(home, { recursive: true, force: true })
}
