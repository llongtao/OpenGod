import React, { useState } from 'react'
import { eml, ics } from './domestic.ts'
export function Domestic({
  send,
  busy
}: {
  send: (path: string, body: unknown) => Promise<boolean>
  busy: boolean
}) {
  const [notice, show] = useState('')
  const [mode, select] = useState('in')
  return (
    <details className="decisionCard domestic">
      <summary>国内邮箱与日历 · 导入导出文件</summary>
      <p>
        选择本机导出的 EML 或 ICS
        文件。仅分析当前文件，不需要邮箱密码。不会上传附件或保存原文。启用主动准备后会按摘要生成文字。
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          const form = e.currentTarget
          const file = new FormData(form).get('file')
          try {
            if (!(file instanceof File) || !file.size || file.size > 8 * 1024 * 1024)
              throw Error('请选择 8 MB 以内的文件')
            const calendar = mode === 'accepted' || mode === 'info'
            if (!file.name.toLowerCase().endsWith(calendar ? '.ics' : '.eml'))
              throw Error('请确认文件类型与导入方向')
            const bytes = new Uint8Array(await file.arrayBuffer())
            const records = calendar ? ics(bytes, mode === 'accepted') : [eml(bytes, mode === 'out')]
            const payload = { source: calendar ? '国内日历' : '国内邮箱', records }
            if (JSON.stringify(payload).length > 47000) throw Error('文件过大，请减少日程条数')
            const ok = await send('sense/sync', payload)
            show(
              ok
                ? '已检查 ' + records.length + ' 条，重复或无行动依据的内容不会新建事项。'
                : '导入未完成'
            )
            if (ok) {
              form.reset()
              select('in')
            }
          } catch (err) {
            show(
              err instanceof Error && err.name === 'Error'
                ? err.message
                : '无法解析，请核对格式和字符编码'
            )
          }
        }}
      >
        <label>
          导入方向
          <select
            aria-label="导入方向"
            value={mode}
            onChange={(e) => {
              select(e.target.value)
              show('')
            }}
          >
            <option value="in">收到的邮件 · EML</option>
            <option value="out">我发出的邮件 · EML</option>
            <option value="info">日历提醒 · ICS</option>
            <option value="accepted">我已确认的日程 · ICS</option>
          </select>
        </label>
        <input type="file" name="file" aria-label="选择导出文件" accept=".eml,.ics" required />
        <button disabled={busy}>只读导入</button>
        <small>日历支持北京时间、UTC 和单次全天事件。已发邮件仅识别明确承诺和等待回复。</small>
        {notice && <p role="status">{notice}</p>}
      </form>
    </details>
  )
}
