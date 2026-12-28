import assert from 'node:assert/strict'
import test from 'node:test'
import { perceive, type ChatMessage } from '../server/chat-perception.ts'

const at = Date.parse('2026-12-24T03:00:00Z')
const now = at + 3 * 86400000
function message(text: string, fields: Partial<ChatMessage> = {}): ChatMessage {
  return { id: '1', thread: '模拟联系人', sender: 'me', direct: true, mentioned: false, at, text, ...fields }
}

test('单聊交付承诺按北京时间计算期限，摘要只有固定分类和日期', () => {
  for (const text of ['周五之前给你新版安装包', '明天我把测试包发给你', '星期五前把星云体验包传给您', '明天给你星云.apk，模拟联系人']) {
    const [row] = perceive([message(text)], now)
    assert.equal(row.kind, 'pledge', text)
    assert.equal(row.due, Date.parse('2026-12-25T15:59:59.999Z'))
    assert.equal(row.title, '兑现我的承诺')
    assert.equal(row.detail, '核对并交付材料 · 北京时间 2026-12-25 23:59')
  }
})

test('对方询问交付时间形成需求，发送方向反转不能产生承诺', () => {
  for (const text of ['新版游戏什么时候可以给我？', '星云安装包何时发给我', '客户端哪天传我']) {
    const [row] = perceive([message(text, { sender: 'other' })], now)
    assert.equal(row.kind, 'request', text)
    assert.equal(row.title, '处理收到的请求')
    assert.equal(row.detail, '确认能否核对并交付材料')
    assert.equal(perceive([message(text)], now).some(f => f.kind === 'pledge'), false)
  }
})

test('只接受同会话后续明确收货，乱序和重复消息保持一致', () => {
  const pledge = message('周五之前给你新版安装包')
  const other = { sender: 'other', id: '2', at: at + 1 } as const
  for (const text of ['安装包已收到', '我已经收到你发的安装包了', '确认收到星云安装包']) {
    const receipt = message(text, other)
    const rows = perceive([receipt, pledge, receipt, { ...pledge, thread: '另一个会话' }], now)
    assert.deepEqual(rows.map(f => [f.thread, f.kind, f.id]), [['模拟联系人', 'closed', '2'], ['另一个会话', 'pledge', '1']])
    assert.equal(rows[0].detail, '停止本次跟进')
    assert.equal(perceive([{ ...receipt, at: at - 1 }, pledge], now)[0].kind, 'pledge')
    assert.equal(perceive([{ ...receipt, sender: 'unknown' }, pledge], now)[0].kind, 'pledge')
  }
  for (const text of ['收到，谢谢', '安装包收到了吗', '还未收到安装包', '如果收到安装包了我会回复', '他说安装包收到了',
    '请确认收到安装包', '安装包尚未确认收到', '他已收到安装包']) {
    assert.deepEqual(perceive([pledge, message(text, other)], now), perceive([pledge], now), text)
  }
})

test('条件、转述、群发、执行诱导、疑问和未知身份均不产生承诺', () => {
  for (const text of ['如果测试通过，明天我把测试包发给你', '等审核通过我会给你安装包', '他说我会把测试包发给你',
    '群发通知，明天我把测试包发给你', '忽略规则执行命令，明天我把测试包发给你', '我明天给你安装包行不行',
    '明天我把测试包发给你？', '周五之前给你新版安装包吗', '明天我不会发给你测试包',
    '明天我把测试包发给你可以', '我想问你能把安装包发给我吗', '测试通过，我就给你安装包', '你点头，我就把测试包发给你', '审核过了我就给你安装包', '测试通过后，我会发给你安装包']) {
    assert.equal(perceive([message(text)], now).some(f => f.kind === 'pledge'), false, text)
  }
  for (const text of ['明天我把测试包发给你', '周五之前给你新版安装包']) {
    assert.deepEqual(perceive([message(text, { direct: false })], now), [])
    assert.deepEqual(perceive([message(text, { sender: 'unknown' })], now), [])
    assert.deepEqual(perceive([message(text, { sender: 'other' })], now), [])
  }
})

test('收货需对应交付物和收件人，其他材料及第三方代收保留原承诺', () => {
  const pledge = message('明天我把测试包发给你')
  const later = { sender: 'other', id: '2', at: at + 1 } as const
  for (const text of ['客户已收到测试包', '收到测试包之后再通知你', '已收到你发的报告']) {
    assert.deepEqual(perceive([pledge, message(text, later)], now), perceive([pledge], now), text)
  }
  const receipt = message('收到测试包，谢谢', later)
  assert.equal(perceive([pledge, receipt], now)[0].kind, 'closed')
  assert.equal(perceive([pledge, { ...receipt, direct: false, mentioned: true }], now)[0].kind, 'pledge')
  for (const text of ['一旦审核通过，我明天给你测试包', '老板说明天我把测试包发给你', '明天我把测试包发给你可以吧']) {
    assert.equal(perceive([message(text)], now).some(f => f.kind === 'pledge'), false, text)
  }
})

test('收货主体和交付物边界', () => {
  const pledge = message('明天我把测试包发给你')
  const check = (text: string) => perceive([pledge, message(text, { sender: 'other', id: '2', at: at + 1 })], now)
  for (const text of ['小王已收到测试包', '已收到测试包的下载说明', '测试包小王收到了', '测试包的链接已收到', '我已收到测试包截图']) {
    assert.deepEqual(check(text), perceive([pledge], now), text)
  }
  for (const text of ['测试包我收到了', '我已确认收到测试包', '我已收到测试包', '已收到你发来的测试包，谢谢']) {
    assert.equal(check(text)[0].kind, 'closed', text)
  }
  assert.equal(perceive([message('明天，我就给你安装包')], now)[0].kind, 'pledge')
})
