import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { chatHost } from '../server/chat-host.ts'
import { chatLogin } from '../server/chat-login.ts'
import { fromLark, fromDing, fromVisible, type Batch, type readChat } from '../server/chat-read.ts'
const now = Date.parse('2030-03-06T11:00:00+08:00')
const larkMsg = {
  message_id: 'msg_1',
  chat_id: 'private-chat',
  chat_type: 'p2p',
  sender: { id: 'mine' },
  msg_type: 'text',
  content: '我会明天提交方案，secret@example.test',
  create_time: now - 5000
}
function lark(messages: unknown[]) {
  return fromLark({ ok: true, identity: 'user', data: { messages } }, 'mine', now)
}
function setup(read: typeof readChat) {
  const e = new Engine(':memory:', {} as never)
  e.now = () => now
  const f = senseHost(e),
    s = new Sense(f.port),
    h = chatHost(e, s, f, read)
  return { e, s, h, f }
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
test('飞书用户和提及过滤、撤回、过期及群发不进入感知', () => {
  assert.throws(() =>
    fromLark({ ok: true, identity: 'bot', data: { messages: [larkMsg] } }, 'mine', now)
  )
  const group = { ...larkMsg, chat_type: 'group', sender: { id: 'peer' } }
  const data = lark([
    larkMsg,
    { ...larkMsg, deleted: true },
    group,
    { ...group, mentions: [{ id: 'mine' }] },
    { ...larkMsg, create_time: now - 9 * 86400000 },
    { ...larkMsg, sender: {} }
  ])
  assert.deepEqual(
    data.messages.map((m) => [m.sender, m.direct, m.mentioned]),
    [
      ['me', true, false],
      ['other', false, true]
    ]
  )
  assert.equal(data.unknown, 1)
})
test('钉钉只接受明确的身份和消息，过滤机器人、非本人群聊和撤回，保留不完整标记', () => {
  const msg = { senderId: 'peer', text: '请帮我明天反馈一下意见', createTime: now, openMessageId: 'd1' }
  const b = fromDing(
    {
      result: {
        hasMore: true,
        conversationMessagesList: [
          {
            singleChat: true,
            openConversationId: 'a',
            messages: [msg, { ...msg, senderType: 'bot' }, { ...msg, recalled: true }]
          },
          {
            singleChat: false,
            openConversationId: 'g',
            messages: [msg, { ...msg, atOpenDingTalkIds: ['me'] }]
          }
        ]
      }
    },
    'me',
    now
  )
  assert.equal(b.partial, true)
  assert.equal(b.messages.length, 2)
  assert.throws(() => fromDing({ success: false }, 'me', now))
  assert.throws(() => fromDing({ result: {} }, 'me', now))
})
test('微信可见文本不能伪造本人身份，读取脚本不含屏幕捕获和输入事件', () => {
  assert.throws(() => fromVisible({ state: 'offline' }), /未运行/)
  const b = fromVisible({ state: 'ok', rows: ['我：我会明天提交方案'] })
  assert.equal(b.scanned, 1)
  assert.deepEqual(b.messages, [])
  assert.deepEqual(b.visibleHints, ['交付日期'])
  assert.doesNotMatch(
    readFileSync(new URL('../scripts/wechat-visible.swift', import.meta.url), 'utf8'),
    /ScreenCaptureKit|CGWindowListCreateImage|CGEvent|AXUIElementSetAttributeValue|AXUIElementPerformAction|screencapture|NSPasteboard/
  )
})
test('来源与总开关、静默去重、后续闭环和只存脱敏摘要', async () => {
  const messages = [larkMsg]
  let calls = 0
  const { e, s, h, f } = setup(async () => {
    calls++
    return lark(messages)
  })
  const source = '飞书'
  h.enable({ source, enabled: true })
  h.tick()
  assert.equal(calls, 0)
  s.enable(true)
  h.tick()
  h.tick()
  await settle()
  assert.equal(calls, 1)
  s.tick()
  assert.equal(s.state().items[0].kind, 'pledge')
  await h.check(source)
  s.tick()
  assert.equal(e.list().length, 1)
  assert.doesNotMatch(
    JSON.stringify([h.state(), e.list(), f.port.snapshot(), s.state()]),
    /private-chat|msg_1|example.test|我会明天提交方案/
  )
  messages.push({ ...larkMsg, content: '方案已经提交了', message_id: 'm2', create_time: now })
  await h.check(source)
  s.tick()
  assert.equal(s.state().items.length, 0)
  h.enable({ source, enabled: false })
  assert.equal(f.port.snapshot().facts.length, 0)
  assert.throws(() => h.manual({ source }))
  assert.throws(() => h.enable({ source, enabled: true, command: 'send' }))
})
test('暂停和关闭丢弃迟到的读取，异常不能携带正文；模拟环境不可发起真实认证', async () => {
  let resolve!: (v: Batch) => void
  const { s, h, e, f } = setup(
    async () =>
      await new Promise<Batch>((r) => {
        resolve = r
      })
  )
  s.enable(true)
  h.enable({ source: '飞书', enabled: true })
  e.setPaused(true)
  h.tick()
  resolve(lark([larkMsg]))
  await settle()
  assert.equal(f.port.snapshot().facts.length, 0)
  assert.throws(() => h.manual({ source: '飞书' }))
  e.setPaused(false)
  h.tick()
  h.enable({ source: '飞书', enabled: false })
  resolve(lark([larkMsg]))
  await settle()
  assert.equal(f.port.snapshot().facts.length, 0)
  const other = setup(async () => {
    throw Error('secret chat')
  })
  other.s.enable(true)
  other.h.enable({ source: '微信', enabled: true })
  await settle()
  assert.doesNotMatch(JSON.stringify(other.h.state()), /secret/)
  await assert.rejects(chatLogin(() => {}, true).execute({ source: '钉钉', step: 'begin' }))
})

test('前置付款条件不能变成承诺，版本或平台不一致的收货保留跟进', async () => {
  const { perceive } = await import('../server/chat-perception.ts')
  const me = {
    id: 'p',
    thread: 'one',
    direct: true,
    mentioned: false,
    sender: 'me' as const,
    at: now - 2000
  }
  for (const text of [
    '你付款，我会给你安装包',
    '你先发材料，明天我给你新版安装包',
    '客户确认后我把包发给你'
  ])
    assert.equal(
      perceive([{ ...me, text }], now).some((m) => m.kind === 'pledge'),
      false,
      text
    )
  for (const [a, b] of [
    ['周五之前给你新版安装包', '已收到旧版安装包'],
    ['我会给你安卓安装包', '已收到 iOS 安装包'],
    ['我会给你 v1.3 安装包', '已收到 v1.2 安装包']
  ]) {
    const state = perceive(
      [
        { ...me, text: a },
        { ...me, text: b, sender: 'other', id: 'r', at: now }
      ],
      now
    )
    assert.equal(state[0].kind, 'pledge')
  }
})
