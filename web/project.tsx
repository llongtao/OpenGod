import React, { useState } from 'react'
import { CheckCheck, CircleCheck, Download, FolderOpen, GitBranch, Terminal } from 'lucide-react'
import { buildRunReport } from './run-report.ts'
import type { Item } from '../server/domain.ts'
import type { ProjectInfo, Selection, TestEvidence } from '../server/project-types.ts'

type Props = {
  suggested?: string
  patrol?: boolean
  request: (path: string, body: unknown) => Promise<any>
  value?: Selection
  change: (v?: Selection) => void
}
export function ProjectInput({ request, value, change, patrol, suggested }: Props) {
  const [root, path] = useState(value?.root || suggested || '')
  const [info, preview] = useState<ProjectInfo>()
  const [standards, setStandards] = useState('')
  const [err, error] = useState('')
  const [loading, wait] = useState(false)
  const [preferences, remember] = useState<Pick<Selection, 'continuous' | 'pace'>>({})
  const initialized=React.useRef(false)
  React.useEffect(()=>{
    if(initialized.current)return
    initialized.current=true
    if(suggested&&!value) void inspect(false)
  },[])
  function clearSelection() {
    if (value) remember({ continuous: value.continuous, pace: value.pace })
    change(undefined)
  }
  async function inspect(pick: boolean) {
    if (patrol) change(undefined)
    wait(true)
    error('')
    try {
      const dir = pick ? (await request('project/pick', {})).root : root.trim()
      if (!dir) return
      preview(undefined)
      clearSelection()
      path(dir)
      const res: ProjectInfo & Pick<Selection, 'standards'> = await request('project/inspect', { root: dir })
      setStandards(res.standards?.lines.join('\n') ?? '')
      preview(res)
      path(res.root)
      change({
        root: res.root,
        standards: res.standards,
        fingerprint: res.fingerprint,
        command: res.defaultCommand,
        automatic: true,
        continuous: (value ?? preferences).continuous ?? true,
        pace: (value ?? preferences).pace,
        apply: patrol ? false : value?.apply ?? true
      })
    } catch (e) {
      error((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="projectForm">
      <div className="row">
        <strong>{root&&root===suggested?'根据历史推测的项目':'项目目录'}</strong>
        <button type="button" className="link" disabled={loading} onClick={() => inspect(true)}>
          <FolderOpen size={16} />
          选择文件夹
        </button>
      </div>
      <div className="pathInput">
        <input
          aria-label="项目目录"
          name="root"
          required
          disabled={loading}
          value={root}
          onChange={(e) => {
            preview(undefined)
            error('')
            clearSelection()
            path(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              inspect(false)
            }
          }}
          placeholder="/Users/…/my-project"
        />
        <button disabled={!root.trim() || loading} type="button" onClick={() => inspect(false)}>
          {loading ? '读取中' : '识别项目'}
        </button>
      </div>
      {err && <p role="alert">{err}</p>}
      {info && value && <small>纳入 {info.files.toLocaleString()} 个文件 · {info.bytes>=1073741824?(info.bytes/1073741824).toFixed(2)+' GB':(info.bytes/1048576).toFixed(1)+' MB'}</small>}
      {info && value && patrol && (
        <>
          <div className="branch">{info.root} · {info.branch}</div>
          {info.defaultCommand ? <p>默认测试 · {info.defaultCommand}</p>
            : <p role="alert">{info.reason || '未识别到默认测试命令，无法巡检'}</p>}
          {info.excluded.map(note => <p key={note}>未覆盖 {note}</p>)}
        </>
      )}
      {info && value && !patrol && (
        <>
          <div className="branch">
            <GitBranch size={14} />
            {info.branch} · 将保留未提交改动
          </div>
          {value.standards && (
            <details className="projectStandards">
              <summary>项目长期验收标准 · {value.standards.lines.length} 条</summary>
              <label>
                每行一条，最多 10 条，每条 160 字
                <textarea
                  aria-label="项目长期验收标准"
                  rows={3}
                  value={standards}
                  placeholder="例如，旧版存档必须能正常读取，新增字段要有默认值"
                  onChange={(e) => {
                    const text = e.target.value
                    setStandards(text)
                    const lines = text.split('\n').map((s) => s.trim()).filter(Boolean)
                    e.target.setCustomValidity(
                      lines.length > 10 || lines.some((line) => line.length > 160)
                        ? '最多 10 条，每条不超过 160 字'
                        : new Set(lines).size !== lines.length ? '请合并重复标准' : ''
                    )
                    change({ ...value, standards: { previous: value.standards!.previous, lines } })
                  }}
                />
              </label>
              <small>开始推进时保存到本机，对该目录本次及后续事项逐条复核。清空后提交可取消，不影响历史事项。</small>
            </details>
          )}
          <label>
            验收命令 <small>在隔离副本执行</small>
            <input
              list="cmds"
              required
              name="command"
              aria-label="验收命令"
              placeholder="例如 npm test"
              value={value.command}
              onChange={(e) => change({ ...value, automatic: false, command: e.target.value })}
            />
            <datalist id="cmds">
              {info.commands.map((cmd) => (
                <option value={cmd} key={cmd} />
              ))}
            </datalist>
          </label>
          {value.command === info.defaultCommand &&
            info.excluded.map((note) => <small key={note}>默认不覆盖 {note}</small>)}
          {!value.command.trim() && info.reason && <p role="alert">{info.reason}</p>}
          {!value.command.trim() && (
            <p role="alert">请填写本地可直接运行的测试命令，例如 npm test 或 python3 -m pytest。</p>
          )}
          <label className="toggle">
            <input
              type="checkbox"
              name="continuous"
              checked={value.continuous ?? true}
              onChange={(e) => change({ ...value, continuous: e.target.checked })}
            />
            长程推进
          </label>
          <small>遇到 Codex 额度不足或限流时自动重试，连续三次验收失败后以高推理强度返工，可能消耗更多额度。请保持本地服务运行。</small>
          <label className="toggle">
            <input
              type="checkbox"
              name="pace"
              checked={!!value.pace}
              onChange={(e) =>
                change({ ...value, pace: e.target.checked ? { calls: 1, minutes: 2 } : undefined })
              }
            />
            附加节流 · 每 2 分钟最多 1 次
          </label>
          <small>OpenGod 不设每日调用次数上限。附加节流仅对本事项生效，Codex 账户额度仍适用。</small>
          <label className="toggle">
            <input
              type="checkbox"
              name="apply"
              checked={value.apply}
              onChange={(e) => change({ ...value, apply: e.target.checked })}
            />
            通过后自动写回项目
          </label>
          <small>
            {value.apply
              ? '仅新增或更新核实过的文件，遇到冲突会先询问你。'
              : '保留副本和补丁，原项目不变。'}
          </small>
        </>
      )}
    </div>
  )
}

function Evidence({ run, label, command }: { run: TestEvidence; label: string; command: string }) {
  const labels = { passed: '通过', environment: '环境故障', code: '代码缺陷', unknown: '无法判定' }
  return (
    <details className="evidence">
      <summary>
        {label} ·{' '}
        {run.classification ? labels[run.classification] : run.ok ? '通过' : '未通过（旧记录）'} ·{' '}
        {run.elapsed} ms
        {run.witness && (run.witness.ok ? ' · 固定反例通过' : ' · 固定反例未通过')}
      </summary>
      <code>{run.command ?? command}</code>
      {run.reason && <p>{run.reason}</p>}
      <pre>{run.output}</pre>
    </details>
  )
}
function downloadReport(item: Item) {
  const report = new Blob([buildRunReport(item)], { type: 'text/markdown;charset=utf-8' })
  const link = document.createElement('a')
  link.download = item.id + '-run-report.md'
  link.href = URL.createObjectURL(report)
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}

export function ProjectDetail({ item: i }: { item: Item }) {
  const p = i.project!
  const latest = p.tests.at(-1)
  return (
    <div className="projectDetail">
      <div className="projectSummary">
        <strong>
          <FolderOpen size={16} />
          {p.config.root}
        </strong>
        <p>
          <GitBranch size={14} />
          {p.branch} <span>·</span>{' '}
          {p.applied
            ? '已写回原项目'
            : p.applied === false
              ? '仅保留副本'
              : p.config.apply
                ? '验收后自动写回'
                : '仅保留副本'}
        </p>
        <p>
          <Terminal size={15} />
          基线命令 {p.config.command}
        </p>
        {p.excluded?.map((note) => (
          <p key={note}>未覆盖 {note}</p>
        ))}
        <button type="button" className="link" onClick={() => downloadReport(i)}>
          <Download size={16} />
          导出运行报告
        </button>
      </div>
      {p.discovery && (
        <div className="projectSummary">
          <strong>自主巡检 · {p.discovery.source === 'audit' ? 'Codex 源码巡检' : '默认测试'}</strong>
          <p>{new Date(p.discovery.confirmedAt).toLocaleString('zh-CN')} 确认</p>
          <p style={{whiteSpace:'pre-line'}}>{p.discovery.evidence}</p>
          {p.discovery.source==='audit'&&p.discovery.confirmations.length>=2&&<p>{p.discovery.confirmations.length/2} 个反例，每项在两份原版副本上复现</p>}
          <p>固定反例复测 · {!p.discovery.witness ? '不适用'
            : latest?.witness ? (latest.witness.ok ? '通过' : '未通过')
            : latest ? '最近一轮未执行' : '待复测'}</p>
        </div>
      )}
      {!!p.standards?.length && (
        <>
          <h4>项目长期验收标准 · 创建时保存</h4>
          <ul>{p.standards.map((line) => <li key={line}>{line}</li>)}</ul>
        </>
      )}
      {i.plan.length > 0 && (
        <>
          <h4>
            开发进度 · {p.completed.length} / {i.plan.length}
          </h4>
          {i.plan.map((step, n) => (
            <div className="taskStep" key={n}>
              {p.completed[n] ? <CircleCheck size={17} /> : <b>{n + 1}</b>}
              <div>
                <strong>{step}</strong>
                {p.completed[n] && <p>{p.completed[n]}</p>}
              </div>
            </div>
          ))}
        </>
      )}
      {p.history.map((d) => (
        <p className="chosen" key={d.id}>
          <CheckCheck size={15} />
          {d.question} {d.options[d.answer!].label}
        </p>
      ))}
      {p.previousBaselines?.map((run, j) => (
        <Evidence key={j} command={p.config.command} run={run} label={'原版测试历史 ' + (j + 1)} />
      ))}
      {p.baseline && <Evidence command={p.config.command} run={p.baseline} label="原版测试" />}
      {p.tests.map((run, j) => (
        <Evidence key={j} command={p.config.command} run={run} label={'独立复测 ' + (j + 1)} />
      ))}
      {p.files.length > 0 && (
        <details className="evidence">
          <summary>文件变更 · {p.files.length}</summary>
          <pre>{p.files.join('\n')}</pre>
        </details>
      )}
      {i.status === 'passed' && (
        <div className="paths">
          验收副本 <code>{p.snapshot}</code>原始基线 <code>{p.base}</code>
        </div>
      )}
    </div>
  )
}
