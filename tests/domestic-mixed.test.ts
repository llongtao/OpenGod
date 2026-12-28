import test from 'node:test'
import assert from 'node:assert/strict'
import { eml } from '../web/domestic.ts'

function mixed(...parts: string[][]) {
  return Buffer.from(
    [
      'Message-ID: <progress@example.test>',
      'Date: Fri, 26 Dec 2031 09:00:00 +0800',
      'Content-Type: multipart/mixed; boundary=parts',
      '',
      ...parts.flatMap((part) => ['--parts', ...part]),
      '--parts--'
    ].join('\r\n')
  )
}

test('已发邮件按顺序保留插图前后的正文和交付承诺，排除图片及文本附件', () => {
  const mail = mixed(
    ['Content-Type: text/plain; charset=UTF-8', '', '进度截图如下。'],
    [
      'Content-Type: image/gif',
      'Content-Disposition: inline',
      'Content-Transfer-Encoding: base64',
      '',
      'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    ],
    ['Content-Type: text/plain', '', '我会在12月30日提交报告。'],
    ['Content-Type: text/plain', 'Content-Disposition: attachment', '', '附件中的旧承诺'],
    ['Content-Type: text/html', '', '<b>请查收。</b>']
  )
  assert.deepEqual(eml(mail, true).text.trim().split(/\s*\n\s*/), [
    '进度截图如下。',
    '我会在12月30日提交报告。',
    '请查收。'
  ])
  assert.equal(eml(mail, false).text, '进度截图如下。\r\n')
})

test('混合正文中的 alternative 只取首个有效版本，并保留后续正文', () => {
  const mail = mixed(
    [
      'Content-Type: multipart/alternative; boundary=versions',
      '',
      '--versions',
      'Content-Type: text/plain',
      '',
      '进度说明',
      '--versions',
      'Content-Type: text/html',
      '',
      '<p>进度说明</p>',
      '--versions--'
    ],
    ['Content-Type: text/plain', '', '明天提交。']
  )
  assert.deepEqual(eml(mail, true).text.trim().split(/\s+/), ['进度说明', '明天提交。'])
})
