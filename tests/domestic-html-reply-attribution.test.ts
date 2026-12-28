import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../server/engine.ts'
import { Sense } from '../server/sense.ts'
import { senseHost } from '../server/sense-host.ts'
import { eml } from '../web/domestic.ts'

function reply(html: string, sent = true) {
  const mail = [
    'Message-ID: <report@example.test>',
    'In-Reply-To: <request@example.test>',
    'Date: Fri, 26 Dec 2031 09:00:00 +0800',
    'Subject: Re: 报告',
    'Content-Type: text/html; charset=UTF-8',
    '',
    html
  ].join('\r\n')
  return eml(Buffer.from(mail), sent)
}

function pending(html: string) {
  const engine = new Engine(':memory:', {} as never)
  try {
    engine.now = () => Date.parse('2031-12-27T09:00:00+08:00')
    const { port, sync } = senseHost(engine)
    const sense = new Sense(port)
    sense.enable(true)
    sync({ source: '国内邮箱', records: [reply(html)] })
    return sense.state().items.map(({ kind, due }) => ({ kind, due }))
  } finally {
    engine.db.close()
  }
}

test('引用日期不影响七天内的无期限承诺，收件保留历史', () => {
  const html = '<div>我会提交报告。</div><div class="gmail_quote">' +
    '<div dir="ltr" class="gmail_attr">项目组 于2031年12月25日写道：<br></div>' +
    '<blockquote class="gmail_quote">能否提供报告？</blockquote></div>'
  assert.deepEqual(pending(html), [{ kind: 'pledge', due: undefined }])
  assert.equal(reply(html).text.trim(), '我会提交报告。')
  assert.match(reply(html, false).text, /12月25日.*能否提供报告/)
})

test('嵌套引用说明和引用结束后保留本人承诺及真实期限', () => {
  const html = "<div class='note gmail_attr'><div>12月25日</div>项目组写道：</div>" +
    '<blockquote>旧文</blockquote><div class="gmail_attr_extra">我会在12月30日提交报告。</div>'
  assert.equal(reply(html).text.trim(), '我会在12月30日提交报告。')
  assert.deepEqual(pending(html), [{ kind: 'pledge', due: Date.UTC(2031, 11, 30, 15, 59, 59) }])
})
