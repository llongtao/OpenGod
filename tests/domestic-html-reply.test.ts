import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { eml } from '../web/domestic.ts'

function reply(html: string, sent = true) {
  const mail = [
    'Message-ID: <reply@example.test>',
    'In-Reply-To: <original@example.test>',
    'References: <original@example.test>',
    'Date: Fri, 26 Dec 2031 09:00:00 +0800',
    'Subject: Re: 材料',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    html
  ].join('\r\n')
  return eml(Buffer.from(mail), sent)
}

function reminders(html: string) {
  const engine = new Engine(':memory:', {} as never)
  try {
    engine.now = () => Date.parse('2031-12-29T09:00:00+08:00')
    const { port, sync } = senseHost(engine)
    const sense = new Sense(port)
    sense.enable(true)
    sync({ source: '国内邮箱', records: [reply(html)] })
    return sense.state().items.map(item => item.kind)
  } finally {
    engine.db.close()
  }
}

const history = '<blockquote type="cite"><div>我会在12月25日提交清单。</div></blockquote>'

test('已发 HTML 确认请求三天未回复，引用中的过期承诺不影响催办', () => {
  assert.deepEqual(reminders('<div>请确认是否收到材料。</div>' + history), ['waiting'])
})

test('嵌套引用结束后仍识别本人承诺，保留承诺优先级', () => {
  const html =
    '<p>请确认时间。</p><BLOCKQUOTE class="old">' + history +
    '我会在12月24日提交清单。</BLOCKQUOTE><p>我会在12月30日提交报告。</p>'
  assert.deepEqual(reminders(html), ['pledge'])
  assert.doesNotMatch(reply(html).text, /清单/)
})

test('仅引用的请求不触发催办，收件仍保留引用文字', () => {
  const html = '<blockquote>请回复。</blockquote>'
  assert.deepEqual(reminders(html), [])
  assert.equal(reply(html, false).text.trim(), '请回复。')
})
