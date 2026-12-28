import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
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
const project = mkdtempSync(join(tmpdir(), 'opengod-ui-project-'))
const base = 'http://127.0.0.1:' + port
const server = spawn(process.execPath, ['server/main.ts'], {
  env: { ...process.env, PORT: String(port), OPENGOD_HOME: home, OPENGOD_INBOX: '', OPENGOD_TEST: '1' },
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
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors: string[] = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url())
  })
  p.setDefaultTimeout(9000)
  const click = (name: string) => p.getByRole('button', { name, exact: true }).first().click()
  await p.goto(base)
  await p.getByLabel('交代目标').waitFor()
  assert.equal(await p.locator('aside > button.nav:visible').count(),3)
  assert.equal(await p.locator('.moreTools[open]').count(),0)
  await p.getByLabel('交代目标').fill('帮我准备一份访谈提纲')
  if(process.env.OPENGOD_DIALOGUE_PREVIEW)await p.screenshot({path:'.local/one/home.png'})
  await p.locator('.manualTools summary').click()
  await click('开始推进')
  await p.locator('.voice .passed.badge').waitFor({timeout:25000})
  assert.equal(await p.locator('dialog[open]').count(),0)
  await click('主动发现')
  const desktop=p.getByRole('switch',{name:'桌面通知'})
  assert.equal(await desktop.getAttribute('aria-checked'),'false')
  await desktop.click()
  await p.getByText(/当前未看到可读卡片/).waitFor()
  await click('立即检查')
  // Exercise the denied -> recheck -> granted path without opening real settings or changing TCC.
  const permissionApi = base + '/api/desktop/permission'
  const tryPermission = async (input:unknown) => (await fetch(permissionApi,{
    method:'POST',headers:{origin:base,'x-opengod':key,'Content-Type':'application/json'},
    body:JSON.stringify(input)
  })).status
  assert.equal(await tryPermission({action:'settings',path:'/tmp'}),400)
  assert.equal(await tryPermission({action:'grant'}),400)
  assert.equal(await tryPermission({action:'settings'}),409)
  const guidePage=await browser.newPage({viewport:{width:390,height:844}})
  guidePage.setDefaultTimeout(12000)
  const actions:string[]=[]
  let permission='denied', platform='darwin', checks=0
  await guidePage.route(base+'/api/state',async route=>{
    const res=await route.fetch()
    const data=await res.json()
    data.desktop={...data.desktop,platform,bundledMac:true,access:permission}
    data.waitingForCodex=[data.items[0].id]
    await route.fulfill({json:data})
  })
  await guidePage.route(permissionApi,async route=>{
    actions.push(route.request().postDataJSON().action)
    await route.fulfill({json:{ok:true}})
  })
  await guidePage.route(base+'/api/desktop/check',async route=>{
    checks++
    await route.fulfill({json:{ok:true}})
  })
  await guidePage.goto(base)
  const guide=guidePage.getByRole('region',{name:'通知感知授权'})
  await guide.waitFor()
  await guidePage.getByRole('button',{name:'1 件在等 Codex'}).click()
  await guidePage.locator('dialog').getByText(/其他 Agent 不会接手/).waitFor()
  await guidePage.getByRole('button',{name:'关闭',exact:true}).click()
  assert.deepEqual(actions,[])
  assert.equal(await guidePage.evaluate(()=>document.documentElement.scrollWidth),390)
  await guide.getByRole('button',{name:'打开辅助功能设置'}).click()
  await guide.locator('summary').click()
  await guide.getByRole('button',{name:'在访达中显示 OpenGod'}).click()
  await guide.getByRole('button',{name:'我已开启，重新检查'}).click()
  await guide.getByText(/还没检测到权限/).waitFor()
  assert.deepEqual(actions,['settings','reveal'])
  await guidePage.setViewportSize({width:1280,height:800})
  await guidePage.getByRole('button',{name:'主动发现',exact:true}).click()
  await guide.waitFor()
  const last=checks
  permission='ok'
  await guidePage.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await guidePage.getByText(/辅助功能已授权/).waitFor()
  assert.ok(checks>last)
  assert.equal(await guide.count(),0)
  platform='win32'
  permission='denied'
  await guidePage.reload()
  await guidePage.getByLabel('交代目标').waitFor()
  assert.equal(await guide.count(),0)
  await guidePage.close()
  console.log('PASS · macOS permission guide, no arbitrary path, recheck, focus recovery, no Windows guide')
  await desktop.click()
  await p.getByRole('switch',{name:'桌面通知',checked:false}).waitFor()
  await p.locator('.otherSources:not(.feedbackPanel)>summary').click()
  await p.getByRole('switch',{name:'主动发现'}).click()
  await p.getByRole('switch',{name:'主动发现',checked:false}).waitFor()
  console.log('PASS · three primary destinations, one field to acceptance, desktop opt-in and opt-out')
  await click('运行设置')
  for(const [name,initial] of [['自动分工',false],['消耗统计',true]] as const){
    await p.getByRole('switch',{name,checked:initial}).click()
    await p.getByRole('switch',{name,checked:!initial}).waitFor()
    await p.getByRole('switch',{name,checked:!initial}).click()
    await p.getByRole('switch',{name,checked:initial}).waitFor()
  }
  const agents = ['Codex','Devin','Gemini']
  const selectAgent = async(name:string,checked:boolean)=>{
    await p.getByRole('switch',{name,checked:!checked,exact:true}).click()
    await p.getByRole('switch',{name,checked,exact:true}).waitFor()
  }
  await selectAgent('自动分工',true)
  for(const name of agents)await selectAgent(name,false)
  await p.getByText(/所有 Agent 已关闭/).waitFor()
  assert.equal(await p.getByRole('button',{name:'刷新额度'}).isDisabled(),true)
  await p.reload()
  await click('运行设置')
  await selectAgent('Gemini',true)
  await p.getByText(/仅使用 Gemini/).waitFor()
  await click('工作台')
  assert.match((await p.locator('.goalBox .scopeHint').getAttribute('title')??''),/交给 Gemini，/)
  await click('运行设置')
  await selectAgent('Devin',true)
  await selectAgent('Codex',true)
  await selectAgent('自动分工',false)
  console.log('PASS · per-agent settings, reload, all-off and solo mode')
  await click('运行双事项样例')
  await p.locator('.decisionCard').waitFor()
  const showOther = async()=>{
    if(!await p.locator('.otherWork[open]').count())await p.locator('.otherWork summary').click()
  }
  await showOther()
  await p.locator('.otherWork .item .passed.badge').first().waitFor()
  await p.reload()
  const confirm = p.getByRole('button', { name: '确认并继续' })
  await confirm.waitFor()
  assert.equal(await confirm.isDisabled(), true)
  await p.setViewportSize({ width: 390, height: 844 })
  assert.equal(await p.locator('body').evaluate((el) => el.scrollWidth), 390)
  await p.locator('.options label').last().click()
  await confirm.click()
  await showOther()
  await p.locator('.otherWork .item .passed.badge').nth(1).waitFor()
  await p.locator('.item', { hasText: '跨天' }).click()
  await p.getByText('已选择 全部计入开始日', { exact: true }).waitFor()
  await p.getByText('已验收成果 · v2').waitFor()
  const download = p.waitForEvent('download')
  await click('保存副本')
  assert.match((await download).suggestedFilename(), /v2\.js$/)
  await click('关闭')
  await p.getByLabel('交代目标').fill('先写在首页')
  await p.locator('.manualTools summary').click()
  await click('更多要求')
  assert.equal(await p.locator('[name=goal]').inputValue(),'先写在首页')
  await p.locator('.optionalFields summary').click()
  await p.locator('[name=goal]').fill('撰写一份体验提纲')
  await p.locator('[name=checks]').fill('包括引言')
  await p.locator('input[type=checkbox]').check()
  for (const [name, value] of Object.entries({ question: '选风格', a: '简约', b: '详细' }))
    await p.locator('[name=' + name + ']').fill(value)
  await click('开始自主推进')
  await p.locator('.turn .options label').first().click()
  await p.locator('.turn').getByRole('button', { name: '确认并继续' }).click()
  await p.locator('.turn .voice .passed.badge').nth(1).waitFor()
  if (process.platform === 'darwin') {
    const file = join(project, 'browser-fixture.cjs')
    writeFileSync(file, 'module.exports=1')
    writeFileSync(
      join(project, 'example.test.cjs'),
      "require('node:assert').equal(require('./browser-fixture.cjs'),2)"
    )
    await p.setViewportSize({ width: 1360, height: 900 })
    await p.locator('.manualTools summary').click()
    await click('本地项目')
    await p.locator('[name=root]').fill(project)
    await click('识别项目')
    await p.locator('dialog .autoFind button').waitFor()
    assert.equal(await p.locator('[name=command]').inputValue(), 'node --test')
    await p.locator('.projectStandards summary').click()
    await p.getByLabel('项目长期验收标准').fill('保留导出格式')
    await p.locator('[name=goal]').fill('修复样例常量')
    await click('开始自主推进')
    await p.locator('dialog .options label').first().click()
    assert.equal(readFileSync(file, 'utf8'), 'module.exports=1')
    await p.locator('dialog').getByRole('button', { name: '确认并继续' }).click()
    await p.locator('dialog .passed.badge').waitFor()
    assert.equal(readFileSync(file, 'utf8'), 'module.exports=2')
    await p
      .locator('.projectDetail')
      .getByText(/独立复测 1 · 通过/)
      .waitFor()
    await p.locator('dialog .check').filter({ hasText: '项目长期标准 · 保留导出格式' }).waitFor()
    const patch = p.waitForEvent('download')
    await click('下载补丁')
    assert.match((await patch).suggestedFilename(), /\.patch$/)
    await click('关闭')
    await p.locator('.manualTools summary').click()
    await click('本地项目')
    await p.locator('[name=root]').fill(project)
    await click('识别项目')
    await p.locator('dialog .autoFind button').waitFor()
    assert.equal(await p.getByLabel('项目长期验收标准').inputValue(), '保留导出格式')
    await click('关闭')
    await p.locator('.moreTools summary').click()
    await click('自主巡检')
    const panel = p.locator('.patrol')
    const scan = async (apply: boolean) => {
      await panel.locator('[name=root]').fill(project)
      await click('识别项目')
      await panel.locator('[name=audit]:enabled').waitFor()
      await panel.locator('[name=audit]').check()
      assert.equal(await panel.locator('[name=history]').isChecked(),false)
      await panel.locator('[name=history]').check()
      await panel.locator('[name=audit]').uncheck()
      assert.equal(await panel.locator('[name=history]').count(),0)
      for (const flag of ['audit', 'apply', 'repeat'])
        assert.equal(await panel.locator('[name=' + flag + ']').isChecked(), false)
      assert.equal(await panel.locator('[name=goal]').count(), 0)
      if (apply) await panel.locator('[name=apply]').check()
      await click('启动巡检')
    }
    await scan(false)
    await panel.locator('article').getByText(/正常/).waitFor()
    assert.equal(await panel.getByRole('button', { name: /打开关联事项/ }).count(), 0)
    writeFileSync(file, 'module.exports=1')
    await scan(true)
    await panel.getByRole('button', { name: /打开关联事项/ }).click()
    await p.locator('dialog .options label').first().click()
    await p.locator('dialog').getByRole('button', { name: '确认并继续' }).click()
    await p.locator('dialog .passed.badge').waitFor({ timeout: 20000 })
    await click('关闭')
    await panel.getByRole('button', { name: /打开关联事项.*已验收/ }).waitFor()
    assert.equal(readFileSync(file, 'utf8'), 'module.exports=2')
    console.log('PASS · healthy scan, reproduced regression, autonomous filing, link, decision and delivery')
    console.log(
      'PASS · saved standards, independent checks, local project, automatic detection, mid-step choice, sandbox tests, write-back and patch'
    )
  }
  await p.setViewportSize({ width: 1280, height: 900 })
  if(!await p.locator('.moreTools[open]').count()) await p.locator('.moreTools summary').click()
  await click('我的牵挂')
  await click('等个回复')
  await p.locator('[name=concern]').fill('等图书馆回复活动名额')
  const d = new Date(Date.now() - 60000)
  await p.locator('[name=due]').fill(new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0,16))
  const optIn = p.locator('[name=autoDraft]')
  assert.equal(await optIn.isChecked(), false)
  await optIn.check()
  await click('记下来')
  await p.locator('.thread.due').waitFor()
  await p.reload()
  await p.getByRole('button',{name:/到了约好的时间/}).click()
  await p.getByRole('button', { name: '看草稿 · 已验收' }).waitFor({ timeout: 25000 })
  await click('一小时后再问')
  await p.locator('.thread.due').waitFor({ state: 'hidden' })
  const state = await (await fetch(base+'/api/state', { headers: {'x-opengod':key} })).json()
  const drafts = state.items.filter((i: {origin:string})=>i.origin === '我的牵挂')
  assert.equal(drafts.length,1)
  assert.equal(drafts[0].id,state.concerns[0].draftId)
  console.log('PASS · personal follow-up, explicit draft opt-in, acceptance, reload, snooze')
  await click('主动发现')
  await p.locator('.otherSources:not(.feedbackPanel)>summary').click()
  const toggle = p.getByRole('switch', {name:'主动发现'})
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await toggle.click()
  await p.locator('button[aria-checked=true]').waitFor()
  await p.locator('.domestic summary').click()
  const file = p.locator('.domestic input[type=file]')
  await p.getByLabel('导入方向').selectOption('out')
  await file.setInputFiles({name:'example.eml',mimeType:'message/rfc822',buffer:Buffer.from(
    'Date: '+new Date().toUTCString()+'\r\nMessage-ID: <outgoing>\r\nSubject: Example\r\n\r\n我会在今天回复。'
  )})
  await click('只读导入')
  await p.getByText('已发邮件中的明确承诺',{exact:true}).waitFor()
  await p.locator('.senseActions').getByText(/已验收.*打开详情/).waitFor({timeout:25000})
  await click('少看这类')
  await p.locator('.sense').getByText('暂无需要准备或观察的事项。').waitFor()
  await p.reload()
  await click('工作台')
  assert.ok(!(await p.locator('main').innerText()).includes('已发邮件中的明确承诺'))
  await click('主动发现')
  await p.locator('.otherSources:not(.feedbackPanel)>summary').click()
  await p.locator('.feedbackPanel>summary').click()
  await click('恢复')
  await p.getByText('已发邮件中的明确承诺',{exact:true}).waitFor()
  await p.setViewportSize({width:390,height:844})
  await p.locator('.domestic summary').click()
  await p.getByLabel('导入方向').selectOption('accepted')
  const start = new Date(Date.now()+86400000).toISOString().slice(0,19).replaceAll(/[-:]/g,'')+'Z'
  await file.setInputFiles({name:'example.ics',mimeType:'text/calendar',buffer:Buffer.from(
    'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:demo\nDTSTART:'+start+'\nSUMMARY:测试\nEND:VEVENT\nEND:VCALENDAR'
  )})
  await click('只读导入')
  await p.getByText('已确认的日程',{exact:true}).waitFor()
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
  for(const source of ['微信后台','飞书','钉钉','微信','微信资料库','微信自动同步']){
    const check=p.getByRole('checkbox',{name:'启用'+source,exact:true})
    await check.click()
    const row=p.getByRole('article',{name:source,exact:true})
    await row.getByText(/检查完成/).waitFor()
    assert.equal(await check.isChecked(),true)
    await row.getByRole('button',{name:'立即检查'+source}).click()
    if(source==='微信自动同步'){
      await row.locator('summary').click()
      await row.getByLabel('WeFlow 应用凭据').fill('wfi_'+'a'.repeat(43))
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
      const saved=p.waitForResponse(r=>r.url()===base+'/api/chat/weflow')
      await row.getByRole('button',{name:'保存到本机并连接'}).click()
      assert.equal((await saved).status(),200)
      assert.equal(await row.getByLabel('WeFlow 应用凭据').inputValue(),'')
    }
    await check.click()
    await row.getByText(/已关闭/).waitFor()
    assert.equal(await check.isChecked(),false)
  }
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
  console.log('PASS · chat toggles and manual check on mobile, isolated transports')
  await toggle.click()
  await p.getByRole('switch',{name:'主动发现',checked:false}).waitFor()
  console.log('PASS · sense Chrome EML, automated draft, hide, reload, restore, mobile ICS, opt-out')
  await p.reload()
  await p.setViewportSize({width:1200,height:860})
  const wish='我想每周留半天陪女儿，可总被工作打断。'
  await p.getByLabel('交代目标').fill(wish)
  await p.getByLabel('交代目标').press('Enter')
  const dialog=p.locator('dialog')
  const stream=p.locator('.talkHistory')
  await stream.getByText(/最容易守住的半天/).waitFor()
  await p.locator('.memoryButton',{hasText:'记忆 · 1'}).waitFor()
  const follow=p.getByLabel('交代目标')
  await follow.fill('她喜欢骑车。')
  await follow.press('Enter')
  await stream.getByText(/让她挑路线/).waitFor()
  assert.equal(await p.locator('.topicList,dialog[open]').count(),0)
  if(process.env.OPENGOD_DIALOGUE_PREVIEW)await p.screenshot({path:'.local/one/preview.png'})
  await p.reload()
  await stream.getByText(/让她挑路线/).waitFor()
  await p.setViewportSize({width:390,height:844})
  assert.ok(await stream.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await p.locator('.manualTools summary').click()
  await click('生成行动计划')
  await stream.locator('.turn').last().locator('.voice .passed.badge').waitFor({timeout:25000})
  await click('明晚 19 点')
  await stream.getByText(/下次聊这件事/).waitFor()
  await click('取消回访')
  await stream.getByText(/到时再问问你进展/).waitFor()
  await click('记忆 · 1')
  await dialog.getByText('查看原话').click()
  await dialog.getByText('「每周留半天陪女儿」').waitFor()
  await click('修改')
  await p.getByLabel('长期记忆',{exact:true}).fill('周六陪家人')
  await click('更新记忆')
  await dialog.locator('.fact',{hasText:'周六陪家人'}).waitFor()
  await dialog.getByRole('checkbox').first().click()
  await dialog.getByRole('checkbox',{checked:false}).first().waitFor()
  await click('遗忘')
  await dialog.getByText('0 条记忆').waitFor()
  await click('回到对话')
  await click('记忆 · 已停用')
  await click('回到对话')
  assert.equal(await p.getByText('新对话',{exact:true}).count(),0)
  await p.getByLabel('交代目标').waitFor()
  console.log('PASS · single conversation, automatic memory, reload, mobile plan and forget')
  assert.deepEqual(errors, [])
  console.log(
    'PASS · Chrome, local API guard, parallel items, reload, mobile decision, retry, acceptance, download, create and review'
  )
} finally {
  await browser.close()
  if (server.exitCode === null) {
    server.kill()
    await once(server, 'exit')
  }
  rmSync(home, { recursive: true, force: true })
  rmSync(project, { recursive: true, force: true })
}
