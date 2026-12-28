import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../server/engine.ts'
import { Fake } from './fake.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { desktopHost, desktopSignal } from '../server/desktop.ts'

const card = { app: '某个本地工具', title: '仅限内部的会议', body: '项目会议将在 15 分钟后开始' }
function setup(read: (signal: AbortSignal) => Promise<unknown>) {
  const e = new Engine(':memory:', new Fake())
  const feed = senseHost(e)
  const s = new Sense(feed.port)
  s.enable(true)
  const host = () => desktopHost(e, s, feed, () => false, read)
  return { e, feed, s, host, d: host() }
}
test('桌面通知独立启用，只保存归类摘要，重复轮询和重启不会重复立项', async () => {
  let scans = 0
  const { e, s, d, feed, host } = setup(async () => {
    scans++
    return { nc: 'ok', notices: [card, card, { ...card, app: 'Codex' }, { ...card, app: '某银行' }] }
  })
  await d.check()
  assert.equal(scans, 0)
  d.enable(true)
  await d.check()
  assert.equal(d.state().kept, 1)
  s.tick()
  assert.equal(e.list().length, 1)
  assert.equal(e.list()[0].origin, '桌面通知')
  assert.equal(s.state().items[0].itemId, e.list()[0].id)
  const serialized = JSON.stringify([e.list(), feed.port.snapshot(), d.state(), s.state()])
  for (const raw of Object.values(card)) assert.equal(serialized.includes(raw), false)
  const next = host()
  assert.equal(next.state().enabled, true)
  await next.check()
  s.tick()
  assert.equal(next.state().kept, 0)
  assert.equal(e.list().length, 1)
  next.enable(false)
  assert.equal(s.state().items.length, 0)
  assert.equal(e.list().length, 1)
  assert.equal(host().state().enabled, false)
  e.db.close()
})
test('关闭、暂停和请求中取消均停止采集，缺权限及异常不暴露内容', async () => {
  let finish!: (data: unknown) => void
  let scans = 0
  const { e, feed, s, d } = setup(async () => {
    scans++
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  d.enable(true)
  e.setPaused(true)
  await d.check()
  e.setPaused(false)
  s.enable(false)
  await d.check()
  assert.equal(scans, 0)
  s.enable(true)
  const p = d.check()
  await d.check()
  assert.equal(scans, 1)
  d.enable(false)
  finish({ nc: 'ok', notices: [card] })
  await p
  assert.equal(feed.port.snapshot().facts.length, 0)
  d.enable(true)
  for (const [result, status] of [
    [{ nc: 'denied', notices: [] }, 'denied'],
    [{ nc: 'ok', notices: [{ body: card.body }] }, 'unavailable']
  ] as const) {
    const r = d.check()
    finish(result)
    await r
    assert.equal(d.state().access, status)
    assert.ok(!JSON.stringify(d.state()).includes(card.body))
  }
  e.db.close()
})
test('明确编号才合并快递进展，签收不催办，不重复处理微信后台消息', async () => {
  let notices = [{ app: '快递', title: '包裹', body: '运单号 SF12345678901 请及时取件' }]
  const { e, s, d } = setup(async () => ({ nc: 'ok', notices }))
  d.enable(true)
  await d.check()
  assert.equal(s.state().items.length, 1)
  notices = [{ app: '快递', title: '包裹', body: '运单号 SF12345678902 已签收' }]
  await d.check()
  assert.equal(s.state().items.length, 1)
  notices[0].body = '运单号 SF12345678901 已签收'
  await d.check()
  s.tick()
  assert.equal(e.list().length, 0)
  assert.equal(s.state().items.length, 0)
  assert.equal(desktopSignal({ ...card, app: 'WeChat' }, Date.now(), true), undefined)
  assert.equal(desktopSignal({ ...card, app: 'WeChat' }, Date.now())?.source, '桌面通知')
  assert.equal(
    desktopSignal({ ...card, body: '验证码 999333，项目会议即将开始' }, Date.now()),
    undefined
  )
  e.db.close()
})
test('续费需要人决定，不编造日期，不代用户操作，反馈后从工作台消失', async () => {
  const { e, d, s } = setup(async () => ({
    nc: 'ok',
    notices: [{ app: '云服务', title: '续费', body: '会员将于明天自动续费' }]
  }))
  d.enable(true)
  await d.check()
  s.tick()
  const [decision] = s.state().decisions
  assert.equal(decision.source, '桌面通知')
  assert.equal(decision.due, undefined)
  assert.equal(e.list().length, 1)
  assert.match(e.list()[0].spec.goal, /不知道订阅/)
  s.feedback({ id: decision.id, action: 'keep' })
  assert.equal(s.state().decisions.length, 0)
  e.db.close()
})
