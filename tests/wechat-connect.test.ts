import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { wechatConnect } from '../server/wechat-connect.ts'

const input = () => ({ token: 'wfi_' + randomBytes(32).toString('base64url') })
test('微信授权取消、全局暂停及迟到的验证不能自动启用', async () => {
  let ok = false,
    commits = 0,
    done!: () => void
  const wx = wechatConnect(
    {
      async prepare() {
        return 'manual'
      },
      async discover() {
        return 17870
      }
    },
    () => ok,
    () => commits++,
    async () =>
      new Promise<void>((resolve) => {
        done = resolve
      })
  )
  assert.throws(() => wx.begin({}), /主动发现/)
  ok = true
  wx.begin({})
  const pending = wx.finish(input())
  await Promise.resolve()
  assert.equal(wx.state(), 'checking')
  assert.throws(() => wx.begin({}), /正在验证/)
  wx.cancel()
  done()
  await assert.rejects(pending, /取消/)
  assert.equal(commits, 0)
  assert.equal(wx.state(), 'idle')
})
test('引导只允许操作组件内的导航、服务和应用名称，授权必须由人确认', () => {
  const src = readFileSync('scripts/mac/OpenGod.swift', 'utf8')
  assert.deepEqual(
    [...src.matchAll(/press\("([^"]+)"\)/g)].map((m) => m[1]),
    ['数据集成', '开启服务', '添加应用']
  )
  assert.doesNotMatch(src, /NSPasteboard|CGEvent|ScreenCaptureKit|com.tencent.xinWeChat/)
})
