import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSpec } from '../web/workbench.ts'

function noticeForm(question: string) {
  const form = new FormData()
  form.set('goal', '撰写社区义诊报名通知')
  form.set('question', question)
  form.set('a', '是')
  form.set('b', '否')
  return form
}

test('相反的预约要求选择相同答案时，选项仍能区分问题', () => {
  const required = buildSpec(noticeForm('是否需要提前预约？'), true).choice!
  const walkIn = buildSpec(noticeForm('是否允许免预约直接到场？'), true).choice!
  assert.notDeepEqual(required.options[0], walkIn.options[0])
  assert.notDeepEqual(required.options[1], walkIn.options[1])
})

test('预设选项保持原顺序，每项说明均包含问题和对应答案', () => {
  const question = '通知采用哪种格式？'
  const form = noticeForm(question)
  form.set('a', '简明清单')
  form.set('b', '分段说明')
  const choice = buildSpec(form, true).choice!
  assert.equal(choice.question, question)
  assert.deepEqual(choice.options.map((o) => o.label), ['简明清单', '分段说明'])
  for (const { label, impact } of choice.options) {
    assert.ok(impact.includes(question))
    assert.ok(impact.includes(label))
  }
})

test('关闭预设问题后忽略表单中残留的问答', () => {
  const spec = buildSpec(noticeForm('是否需要提前预约？'), false)
  assert.deepEqual(spec, { title: '撰写社区义诊报名通知', goal: '撰写社区义诊报名通知', criteria: [] })
})
