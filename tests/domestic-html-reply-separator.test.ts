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

test('发件人信息后的过期承诺不影响三天未回复的催办', () => {
  const html =
    '<div>请确认是否收到材料。</div><hr><div><b>发件人：</b>项目组</div><div>我会在12月25日提交清单。</div>'
  assert.deepEqual(reminders(html), ['waiting'])
})

test('普通分隔线后仍识别本次回复中的承诺', () => {
  assert.deepEqual(reminders('请确认材料。<hr>我会在12月30日提交报告。'), ['pledge'])
})
