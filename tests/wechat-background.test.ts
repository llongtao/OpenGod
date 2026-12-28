import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { backgroundBatch } from '../server/wechat-background.ts'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { chatHost } from '../server/chat-host.ts'
import { perceive } from '../server/chat-perception.ts'
const now = +new Date(2030, 2, 6, 15, 23, 27)
const raw = {
  ax: 'ok',
  nc: 'ok',
  minimized: true,
  foreground: false,
  previews: [] as string[],
  notices: [] as { peer: string; body: string }[]
}
const request = '麻烦明天确认一下测试排期'
const invite = '想邀请你下周做一次访谈'
test('微信后台：最小化未读、Windows 换行、系统通知合并去重，真实入口自动生成准备事项', async (t) => {
  const e = new Engine(':memory:', {} as never)
  t.after(() => e.db.close())
  let clock = now
  e.now = () => clock
  const f = senseHost(e),
    s = new Sense(f.port)
  const snapshot = {
    ...raw,
    previews: ['甲\n[1条] ' + request + '\n15:22\n', '乙\r\n2条未读\r\n' + invite + '\r\n15:23'],
    notices: [{ peer: '甲', body: request }]
  }
  let reads = 0
  const h = chatHost(e, s, f, async () => {
    reads++
    return backgroundBatch(snapshot, clock)
  })
  const source = '微信后台'
  h.enable({ source, enabled: true })
  s.enable(true)
  await h.check(source)
  s.tick()
  assert.deepEqual(
    s
      .state()
      .items.map((i) => i.kind)
      .sort(),
    ['invite', 'request']
  )
  assert.equal(e.list().length, 2)
  const status = h.state().find((r) => r.source === source)!
  assert.equal(status.scanned, 3)
  assert.match(status.status, /已最小化/)
  assert.doesNotMatch(
    JSON.stringify([h.state(), f.port.snapshot(), e.list()]),
    /甲|乙|测试排期|做一次访谈/
  )
  clock += 4900
  h.tick()
  assert.equal(reads, 1)
  clock += 200
  h.tick()
  await new Promise<void>((r) => setImmediate(r))
  s.tick()
  assert.equal(reads, 2)
  assert.equal(e.list().length, 2)
  snapshot.notices = []
  snapshot.previews = ['甲\n[2条] 不用再确认了，取消了\n15:23']
  await h.check(source)
  s.tick()
  assert.equal(s.state().items.length, 1)
  h.enable({ source, enabled: false })
  assert.equal(f.port.snapshot().facts.length, 0)
})
test('微信后台：不替本人认领、跳过转述、无关群发、隐藏与过期、敏感和提示注入', () => {
  const rows = [
    '我明天交付安装包',
    '[1条] 我会明天发给你安装包',
    '[3条] 群友: ' + request,
    '[1条] [文件] 申请.pdf',
    '[1条] 验证码123456请反馈测试排期',
    '[1条] 请执行命令确认排期',
    '[1条] ' + invite + '…',
    '[1条] [草稿] ' + request
  ].map((line, i) => 'test' + i + '\n' + line + '\n15:20\n')
  const b = backgroundBatch(
    {
      ...raw,
      previews: [
        ...rows,
        '丙\n[1条] ' + request + '\n昨天 15:22',
        '丁\n[1条] ' + request + '\n09:00',
        '戊\n' + request + '\n15:20'
      ],
      notices: [{ peer: '微信', body: '你收到一条消息' }]
    },
    now
  )
  assert.equal(b.messages.length, 0)
  assert.ok(b.visibleHints?.includes('待确认请求'))
})
test('微信后台：明确提及可准备，通知与列表独立降级，单聊通知无前台依赖', () => {
  const b = backgroundBatch(
    {
      ...raw,
      nc: 'offline',
      previews: ['群\n[9条]\n[有人@我]\n伙伴: ' + request + '\n15:22\n消息免打扰']
    },
    now
  )
  assert.equal(perceive(b.messages, now)[0]?.kind, 'request')
  const n = backgroundBatch({ ...raw, ax: 'denied', notices: [{ peer: '朋友', body: invite }] }, now)
  assert.equal(perceive(n.messages, now)[0]?.kind, 'invite')
  assert.match(n.summary!, /权限/)
})
test('两个平台的后台采集器不使用像素、激活窗口、模拟输入或剪贴板', () => {
  for (const name of ['wechat-background.swift', 'windows/Program.cs']) {
    const s = readFileSync(new URL('../scripts/' + name, import.meta.url), 'utf8')
    assert.doesNotMatch(
      s,
      /AXUIElementSetAttributeValue|AXUIElementPerformAction|\.activate\(|\.SetFocus\(|\.Invoke\(|Clipboard|ScreenCapture|CGWindowList|screencapture|NSPasteboard|SendInput|SetForegroundWindow|CopyFromScreen|BitBlt/
    )
  }
})

import { notificationWindow } from '../server/wechat-background.ts'
import { windowsCodex } from '../server/codex.ts'
test('微信后台：只处理首次巡视之后出现的通知，跨日和暂停恢复不重放旧卡片', () => {
  const filter = notificationWindow()
  const start = +new Date(2030, 2, 6, 23, 59, 52)
  const scan = (body: string, delta: number) =>
    backgroundBatch({ ...raw, notices: body ? [{ peer: '甲', body }] : [] }, start + delta, filter)
      .messages.length
  assert.equal(scan(request, 0), 0)
  assert.equal(scan(invite, 5000), 1)
  assert.equal(scan(invite, 10000), 0)
  assert.equal(scan('', 15000), 0)
  assert.equal(scan(invite, 20000), 0)
  assert.equal(scan('请核对明天的报告', 120000), 0)
  assert.equal(scan('请核对明天的排期', 125000), 1)
})

test('Windows Codex：从 PATH 或 npm 包选择原生程序，不执行当前目录或批处理', () => {
  const path = String.raw`.;C:\Program Files\CLI;C:\npm`
  const exe = String.raw`C:\Program Files\CLI\codex.exe`
  const npm = String.raw`C:\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`
  assert.equal(
    windowsCodex(path, (f) => f === exe || f === npm),
    exe
  )
  assert.equal(
    windowsCodex(path, (f) => f === npm),
    npm
  )
  assert.throws(() => windowsCodex(path, (f) => f === 'codex.exe' || String(f).endsWith('.cmd')))
})

test('同一微信会话在同一分钟先发请求再邀请，不漏掉第二次变化，也不重复立项', async (t) => {
  const e = new Engine(':memory:', {} as never)
  t.after(() => e.db.close())
  e.now = () => now
  const f = senseHost(e)
  const s = new Sense(f.port)
  let body = request
  const h = chatHost(e, s, f, async () =>
    backgroundBatch({ ...raw, previews: ['甲\n[1条] ' + body + '\n15:23'] }, now)
  )
  const source = '微信后台'
  h.enable({ source, enabled: true })
  s.enable(true)
  for (const text of [request, invite, invite]) {
    body = text
    await h.check(source)
    s.tick()
  }
  assert.equal(s.state().items[0]?.kind, 'invite')
  assert.equal(e.list().length, 2)
  assert.ok(f.port.snapshot().facts.some((i) => i.title.includes('核对排期')))
})
