import { plainRanking,rankingResult,type Evidence } from './public-web.ts'
import {lookup,allowPublic} from './intent.ts'
import {isPrivate} from './learning.ts'
import {Attention} from './attention.ts'
import {batchItems,partition} from './flow.ts'
import { preparePatrol, removeTree } from './project-io.ts'
import { join } from 'node:path'
import { Dialogue, type Thread } from './dialogue.ts'
import { repairWait, retryWait, windowWait } from './continuation.ts'
import type { Wait } from './domain.ts'
import { blocksTest } from './project-test.ts'
import { ProjectRunner, projectRubric } from './project-run.ts'
import { standardsSchema, ProjectError, type Discovery, type Selection, type StepResult, type TestEvidence } from './project-types.ts'
import { startProject, inspectProject, deliver, inside, changes } from './project-files.ts'
import { realpathSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import {
  specSchema,
  canRoute,
  hash,
  titles,
  terminal,
  question,
  responses,
  rubric,
  type Item,
  type Check
} from './domain.ts'
import { verify } from './checks.ts'
import type { Agent } from './codex.ts'

export class Conflict extends Error {}
const newId = () => randomUUID()
export function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
export class Engine {
  attention: Attention
  dialogue: Dialogue
  db: DatabaseSync
  agent: Agent
  publicReader?: (goal:string,signal:AbortSignal)=>Promise<Evidence|undefined>
  agentHold?: (item: Item) => string | undefined
  store?: string
  projects?: ProjectRunner
  active = new Map<string, AbortController>()
  private heldReturns=new Map<string,{id:string;value:unknown;failure?:string}>()
  now = () => Date.now()
  stopped = false
  inspecting = false
  private readonly notifyDecision?: () => void | Promise<void>
  private pendingDecisions?: Map<string, string>
  constructor(path: string, agent: Agent, store?: string, notifyDecision?: () => void | Promise<void>) {
    this.notifyDecision = notifyDecision
    if (store) {
      this.store = realpathSync(store)
      this.projects = new ProjectRunner(this.store, agent)
    }
    this.agent = agent
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS item_queue ON items(json_extract(data,'$.status'),json_extract(data,'$.due'));
      CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY, content TEXT NOT NULL,item TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,item TEXT NOT NULL,stage TEXT NOT NULL,started INTEGER NOT NULL,pid INTEGER,ended INTEGER,outcome TEXT);
      CREATE INDEX IF NOT EXISTS attempt_times ON attempts(item,started);
      CREATE UNIQUE INDEX IF NOT EXISTS live ON attempts(item) WHERE ended IS NULL;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);`)
    this.dialogue = new Dialogue(this.db)
    this.attention = new Attention(this)
    // Older servers persisted either a scheduled wait or just a note and due time.
    // Release only this retired policy. Re-evaluate optional pacing on dispatch.
    this.tx(() => {
      // Recalculate from the original rejection time, never from restart time.
      const pending = this.db.prepare(`
        SELECT data FROM items WHERE json_extract(data,'$.status')='queued'
        AND json_extract(data,'$.wait.kind')='repair'
      `).all()
      for (const row of pending) {
        const i: Item = JSON.parse(String(row.data))
        const event = i.events.at(-1)
        if (!event || event.message !== i.wait!.reason + '，到期自动继续') continue
        const next = repairWait(i, event.at)
        if (next && next.due < i.due) this.defer(i, next)
      }
      const reason = '24 小时调用已达上限'
      const rows = this.db.prepare(`
        SELECT data FROM items WHERE json_extract(data,'$.status') IN ('queued','paused')
          AND (json_extract(data,'$.wait.reason')=? OR json_extract(data,'$.note')=?)
      `).all(reason, reason + '，到期自动继续')
      for (const row of rows) {
        const i: Item = JSON.parse(String(row.data))
        if (i.wait && (i.wait.kind !== 'quota' || i.wait.reason !== reason)) continue
        delete i.wait
        i.due = 0
        this.save(i, i.status === 'paused' ? '已取消本地每日调用上限，保持暂停' : '已取消本地每日调用上限，原阶段重新排队')
      }
    })
  }
  projectStandards(identity: string) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get('standards:' + identity)
    const lines = row ? standardsSchema.parse(JSON.parse(String(row.value))) : []
    return { previous: hash(JSON.stringify(lines)), lines }
  }
  list(): Item[] {
    return this.db
      .prepare('SELECT data FROM items ORDER BY rowid DESC')
      .all()
      .map((r) => JSON.parse(String(r.data)))
  }
  private runnable(status: 'checking' | 'queued'): Item[] {
    return this.db
      .prepare(
        `SELECT data FROM items
      WHERE json_extract(data,'$.status')=? AND json_extract(data,'$.due')<=?
      ORDER BY rowid`
      )
      .all(status, this.now())
      .map((row) => JSON.parse(String(row.data)))
  }
  get(id: string): Item {
    const row = this.db.prepare('SELECT data FROM items WHERE id=?').get(id)
    if (!row) throw new Conflict('找不到该事项')
    return JSON.parse(String(row.data))
  }
  get paused() {
    return !!this.db.prepare("SELECT 1 FROM settings WHERE key='pause'").get()
  }
  setPaused(on: boolean) {
    this.db.exec(
      on
        ? "INSERT OR IGNORE INTO settings VALUES('pause','1')"
        : "DELETE FROM settings WHERE key='pause'"
    )
  }
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    const pending = new Map<string, string>()
    this.pendingDecisions = pending
    let result: T
    try {
      result = fn()
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    } finally {
      this.pendingDecisions = undefined
    }
    pending.forEach(() => this.sendDecisionNotification())
    return result
  }
  private sendDecisionNotification() {
    const send = this.notifyDecision
    if (send)
      void Promise.resolve()
        .then(() => send())
        .catch(() => {})
  }
  save(i: Item, note: string) {
    const decision =
      i.status === 'decision' && i.decision?.answer === undefined ? i.decision?.id : undefined
    const isNew =
      this.notifyDecision &&
      decision &&
      this.db
        .prepare("SELECT json_extract(data,'$.decision.id') AS card FROM items WHERE id=?")
        .get(i.id)?.card !== decision
    i.updated = this.now()
    i.rev++
    i.note = note
    i.events.push({ at: i.updated, message: note })
    this.db
      .prepare('INSERT INTO items VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(i.id, JSON.stringify(i))
    if (this.pendingDecisions) {
      if (isNew && decision) this.pendingDecisions.set(i.id, decision)
      else if (this.pendingDecisions.get(i.id) !== decision) this.pendingDecisions.delete(i.id)
    } else if (isNew) this.sendDecisionNotification()
    return i
  }
  async createProject(raw: unknown, key: string, config: Selection) {
    const spec = specSchema.parse(raw)
    const store = this.store
    if (!store || spec.source) throw new Conflict('不支持该项目类型')
    if (this.db.prepare('SELECT 1 FROM requests WHERE key=?').get(key))
      return this.create(spec,key,'本地项目',config)
    const id=newId()
    let keep=false
    try {
      const project = await preparePatrol(store,id,config)
      if (this.stopped) throw new Conflict('服务已停止')
      const item=this.create(spec,key,'本地项目',config,undefined,undefined,undefined,{id,project})
      keep=item.id===id
      return item
    } finally {
      if(!keep) await removeTree(join(store,'projects',id))
    }
  }
  create(raw: unknown, key: string, origin = '手动交代', config?: Selection, discovery?: Discovery, preparedDeps?: string, thread?: Thread, prepared?:{id:string;project:import('./project-types.ts').Project}) {
    const spec = specSchema.parse(raw)
    if (thread && (config || spec.source || !['手动交代','手动协作'].includes(origin))) throw new Conflict('只能在手动文字对话中继续')
    const content = hash(JSON.stringify(thread ? [spec,thread] : config ? [spec, config] : spec))
    const existing = this.db.prepare('SELECT * FROM requests WHERE key=?').get(key)
    if (existing) {
      if (existing.content !== content) throw new Conflict('同一次提交的内容发生变化')
      return this.get(String(existing.item))
    }
    const id = prepared?.id ?? newId()
    if (config) {
      if (!this.store || spec.source) throw new Conflict('不支持该项目类型')
      if (
        this.list().some(
          (i) =>
            i.project &&
            !terminal(i.status) &&
            (inside(i.project.config.root, config.root) || inside(config.root, i.project.config.root))
        )
      )
        throw new Conflict('这个项目已有未结束的事项，请先完成或终止它')
    }
    // Check before copying the project. The service owns the store exclusively and creation is synchronous.
    const edit = config?.standards
    if (config && edit) {
      const { identity } = inspectProject(config.root, this.store!)
      if (this.projectStandards(identity).previous !== edit.previous)
        throw new Conflict('项目长期验收标准已更新，请重新识别目录后核对')
    }
    const project = config ? prepared?.project ?? startProject(this.store!, id, config, discovery ? preparedDeps : undefined) : undefined
    return this.tx(() => {
      if (project) {
        if (discovery) {
          if (discovery.digest !== project.baseDigest) throw new Conflict('巡检后代码已变化，需要重新检查')
          project.discovery = discovery
        }
        project.standards = edit ? standardsSchema.parse(edit.lines) : this.projectStandards(project.identity).lines
        if (edit) {
          this.db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)')
            .run('standards:' + project.identity, JSON.stringify(project.standards))
          delete project.config.standards
        }
      }
      this.db.prepare('INSERT INTO requests VALUES (?,?,?)').run(key, content, id)
      if (thread && !thread.proactive && !thread.observation) {
        thread = { ...thread }
        if (!this.dialogue.enabled('ignorePreferences')) thread.noLearning = true
        if (!this.dialogue.enabled('ignoreInitiative')) thread.noInitiative = true
      }
      const created = this.save(
        {
          id,
          spec,
          origin,
          project,
          created: this.now(),
          updated: 0,
          rev: 0,
          status: 'queued',
          thread,
          stage: thread?.mode === 'talk' || thread?.observation ? 'work' : 'plan',
          runs: 0,
          errors: 0,
          repairs: 0,
          due: 0,
          note: '',
          feedback: '',
          results: [],
          plan: [],
          events: []
        },
        project ? '已保存项目基线，等待原版测试和规划' : thread?.mode === 'talk' ? '等待回复' : thread?.observation ? '等待检查运行变化' : '已接收，等待规划'
      )
      if (thread) {
        const text = this.dialogue.status(created)
        if (text) {
          created.results.push({text,sha:hash(text),checks:[],time:this.now()})
          created.status='passed'
          this.save(created,'本地回复')
        }
      }
      return created
    })
  }
  answer(id: string, decision: string, index: number) {
    return this.tx(() => {
      const i = this.get(id),
        d = i.decision
      if (!d || d.id !== decision || !Number.isInteger(index) || !d.options[index])
        throw new Conflict('这张决策卡已失效')
      if (d.answer === index) return i
      if (d.answer !== undefined || i.status !== 'decision') throw new Conflict('请刷新后确认当前决策')
      d.answer = index
      d.answeredAt = this.now()
      i.status = 'queued'
      i.stage = 'work'
      i.due = 0
      if (i.project) {
        const p = i.project
        if (p.resolution === 'conflict') {
          if (index === 0) {
            try {
              this.verifySnapshot(i)
            } catch (err) {
              if (!(err instanceof ProjectError)) throw err
              delete p.resolution
              return this.rejectProject(i, err.message)
            }
            p.applied = false
            p.ready = false
            i.status = 'passed'
            return this.save(i, '保留已验收副本，未改写原目录')
          }
          const meta = inspectProject(p.config.root, this.store!)
          if (meta.identity !== p.identity)
            throw new Conflict('项目目录已被替换，请保留副本并重新选择项目')
          const fresh = startProject(this.store!, newId(), {
            ...p.config,
            fingerprint: meta.fingerprint
          })
          fresh.history = p.history
          fresh.discovery = p.discovery
          fresh.standards = p.standards
          i.project = fresh
          i.plan = []
          i.stage = 'plan'
          i.feedback = ''
          i.errors = 0
          i.repairs = 0
          delete i.decision
          return this.save(i, '基于当前目录的新快照重新规划')
        }
        if (p.resolution === 'retry') {
          delete p.resolution
          if (index === 1) {
            i.status = 'stopped'
            return this.save(i, '已终止，未写入项目')
          }
          i.repairs = 0
        } else p.history.push(d)
      }
      return this.save(i, '已选择「' + d.options[index].label + '」，自动续办')
    })
  }
  amend(id:string,rev:number,extra:string,request:string){
    const saved=this.tx(()=>{
      const key='amend:'+request
      const seen=this.db.prepare('SELECT item,content FROM requests WHERE key=?').get(key)
      if(seen){
        if(seen.item!==id||seen.content!==hash(extra))throw new Conflict('补充内容已变化')
        return this.get(id)
      }
      const i=this.get(id)
      if(!i.thread||i.thread.batch||i.thread.sorting||i.thread.waiting||i.thread.investigation||i.thread.observation||i.thread.proactive||i.project||i.spec.source||i.spec.choice||i.decision||i.rev!==rev||!['queued','running'].includes(i.status))throw new Conflict('事项已变化，请重新发送补充要求')
      const goal=i.spec.goal+'\n补充要求：'+extra
      i.spec=specSchema.parse({...i.spec,goal})
      i.thread.lookup=lookup(goal)
      delete i.thread.needs
      if(i.thread.lookup)i.thread.mode='talk'
      delete i.thread.sourceUrl
      i.thread.amended=!!i.attempt
      i.stage=i.thread.mode==='talk'?'work':'plan'
      i.plan=[];i.results=[];i.feedback='';i.errors=0;i.repairs=0;i.due=0
      delete i.wait
      this.db.prepare('DELETE FROM memory_snapshot WHERE item=?').run(id)
      this.db.prepare('DELETE FROM recall_log WHERE item=?').run(id)
      this.db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key,hash(extra),id)
      return this.save(i,'收到补充要求，按新要求重新处理')
    })
    if(saved.attempt&&saved.thread?.amended)this.active.get(saved.attempt)?.abort()
    return saved
  }
  action(id: string, rev: number, action: 'pause' | 'resume' | 'stop' | 'retry') {
    const result = this.tx(() => {
      const i = this.get(id)
      if (i.rev !== rev || terminal(i.status)) throw new Conflict('事项已更新，请重新查看')
      if (action === 'stop' || action === 'pause') {
        if (i.status === 'uncertain' || (action === 'pause' && ['paused', 'blocked'].includes(i.status)))
          throw new Conflict('请先核实当前执行')
        i.status = action === 'stop' ? 'stopped' : 'paused'
        if(i.thread?.batch)delete i.thread.batch
        if(i.thread?.sorting)delete i.thread.sorting
        return this.save(
          i,
          i.attempt
            ? '已停止采纳本轮结果，等待进程退出'
            : action === 'stop'
              ? '已终止，未执行的方案作废'
              : '已暂停'
        )
      }
      if (i.attempt || (action === 'resume' ? i.status !== 'paused' : i.status !== 'blocked'))
        throw new Conflict('目前不能恢复')
      i.status = i.decision && i.decision.answer === undefined ? 'decision' : 'queued'
      i.due = i.wait?.due ?? 0
      i.errors = 0
      if (action === 'retry') i.repairs = 0
      return this.save(i, action === 'resume' ? '已恢复' : '已请求重试')
    })
    if (result.attempt) this.active.get(result.attempt)?.abort()
    return result
  }
  private defer(i: Item, wait: Wait) {
    i.status = 'queued'
    i.wait = wait
    i.due = wait.due
    this.save(i, wait.reason + '，到期自动继续')
  }
  private holdForAgent(i: Item, reason: string) {
    if (i.status === 'queued' && i.note === reason && !i.wait) return
    i.status = 'queued'
    i.due = 0
    delete i.wait
    this.save(i, reason)
  }
  error(i: Item, message: string) {
    if(i.thread?.pulse){
      const w=this.attention.list().find(w=>w.id===i.thread?.pulse?.id)
      if(w){w.failure='本轮未完成，将按计划再检查';this.attention.save(w)}
      i.status='blocked';this.save(i,message);return
    }
    const hold = this.agentHold?.(i)
    if (hold && (hold === message || message === '暂无可核实的订阅或免费额度'))
      return this.holdForAgent(i, hold)
    if(message==='暂无可核实的订阅或免费额度')return this.defer(i,{kind:'provider',due:this.now()+300000,reason:message})
    const wait = retryWait(i, message, this.now())
    if (wait) return this.defer(i, wait)
    i.errors++
    if (i.errors > 2) {
      i.status = 'blocked'
      this.save(i, message + '。已达本轮重试上限')
    } else {
      i.status = 'queued'
      i.due = this.now() + [5000, 30000][i.errors - 1]
      this.save(i, message + '，稍后自动重试')
    }
  }
  verdict(i: Item, checks: Check[]) {
    const r = i.results.at(-1)!
    if (r.sha !== hash(r.text)) throw Error('成果与记录不匹配')
    r.checks = checks
    const bad = checks.filter((c) => !c.ok)
    if (checks.length && !bad.length) {
      i.status = 'passed'
      this.save(i, `${checks.length} 项验收全部通过，成果已保存`)
    } else {
      i.feedback = bad.map((c) => c.label + '：' + c.detail).join('\n')
      i.stage = 'work'
      i.repairs++
      if (i.repairs > 2 || bad.some((c) => c.label === '复现原问题')) {
        i.status = 'blocked'
        this.save(i, '未通过，已停止自动返工。' + i.feedback.slice(0, 120))
      } else {
        i.status = 'queued'
        this.save(i, `${bad.length} 项未通过，自动返工第 ${i.repairs} 次`)
      }
    }
  }
  projectRepair(i: Item, why: string) {
    const p = i.project!
    i.stage = 'work'
    i.feedback = why
    i.repairs++
    const wait = repairWait(i, this.now())
    if (wait) return this.defer(i, wait)
    if (i.repairs >= 3) {
      p.resolution = 'retry'
      i.decision = {
        id: newId(),
        question: '连续三次未通过，是否继续修复？',
        recommended: 0,
        reason: why.slice(0, 600),
        options: [
          { label: '继续修复', impact: '保留已有改动和失败证据，再尝试三次。' },
          { label: '结束事项', impact: '保留记录，不写回项目。' }
        ]
      }
      i.status = 'decision'
      this.save(i, '连续未通过，等待你决定是否继续')
    } else {
      i.status = 'queued'
      this.save(i, '未通过验收，自动修复第 ' + i.repairs + ' 次 · ' + why.slice(0, 130))
    }
  }
  blockTest(i: Item, test: TestEvidence) {
    i.status = 'blocked'
    const label = test.classification === 'environment' ? '环境故障' : '无法判定'
    this.save(i, '验收阻塞 · ' + label + ' · ' + (test.reason || '请核实测试输出'))
  }
  rejectProject(i: Item, reason: string) {
    i.status = 'blocked'
    i.feedback = reason
    return this.save(i, '项目拒收 · ' + reason)
  }
  verifySnapshot(i: Item) {
    const p = i.project!
    const proof = p.tests.at(-1)?.witness
    if (p.discovery?.witness && (!proof?.ok || proof.sha !== hash(p.discovery.witness)))
      throw new ProjectError('缺少巡检反例通过证据')
    const diff = changes(p.base, p.snapshot, p.baseDigest, p)
    if (diff.command && diff.command !== p.tests.at(-1)?.command)
      throw new ProjectError('复测命令不完整，拒绝验收')
    if (diff.digest !== p.artifact || hash(diff.patch) !== i.results.at(-1)?.sha)
      throw new ProjectError('已测试快照发生变化，拒绝验收')
  }
  projectStep(i: Item, step: StepResult) {
    const p = i.project!,
      report = step.report
    if (!p.retest && report.question.trim()) {
      const q = question.parse({ question: report.question, options: report.options })
      if (!q.options[report.recommended] || !report.reason.trim()) throw Error()
      i.decision = {
        ...q,
        id: newId(),
        recommended: report.recommended,
        reason: report.reason.slice(0, 700)
      }
      i.status = 'decision'
      return this.save(i, '开发中遇到新的取舍，等待决定后继续当前步骤')
    }
    if (step.failure) return this.projectRepair(i, step.failure)
    // Recheck recovered results too, including intermediate steps without tests.
    const actual = changes(p.base, step.snapshot, p.baseDigest, p)
    if (actual.command) {
      const final = p.retest || p.repairing || p.completed.length + 1 >= i.plan.length
      if (
        (final || step.test || step.changes) &&
        (!step.changes || actual.command !== step.test?.command)
      )
        throw new ProjectError('缺少完整的自动复测命令或结果')
    }
    if (step.changes && (actual.digest !== step.changes.digest || actual.patch !== step.changes.patch))
      throw new ProjectError('步骤快照与复测结果不一致')
    if (actual.command) p.files = actual.files
    p.snapshot = step.snapshot
    if (!p.repairing && !p.retest) p.completed.push(report.summary.slice(0, 800) || '已执行')
    if (!step.changes || !step.test) {
      i.status = 'queued'
      return this.save(i, '步骤 ' + p.completed.length + ' 已完成 · ' + report.summary.slice(0, 160))
    }
    const { patch, digest, files } = actual
    p.files = files
    p.artifact = digest
    delete p.retest
    p.tests.push(step.test)
    i.results.push({
      text: patch,
      sha: hash(patch),
      time: this.now(),
      checks: [
        {
          label: '独立复测 · ' + (step.test.command ?? p.config.command),
          ok: step.test.ok,
          detail: step.test.output
        }
      ]
    })
    if (blocksTest(step.test)) {
      p.retest = true
      return this.blockTest(i, step.test)
    }
    if (!step.test.ok) {
      p.repairing = true
      return this.projectRepair(i, step.test.output)
    }
    i.stage = 'review'
    i.status = 'queued'
    this.save(i, '独立测试通过，等待 Codex 按目标复核 ' + files.length + ' 个文件')
  }
  deliverProject(i: Item) {
    const p = i.project!
    try {
      if (p.discovery) this.verifySnapshot(i)
      const result = deliver(this.store!, p, i.results.at(-1)!.sha)
      if (result === 'conflict') {
        p.resolution = 'conflict'
        i.status = 'decision'
        i.decision = {
          id: newId(),
          question: '原项目有新改动，如何处理这份成果？',
          recommended: 0,
          reason: '验收期间原目录发生变化。已停止回写，保留原文件和验收副本。',
          options: [
            { label: '只留副本', impact: '保留补丁与副本，不改动原项目。' },
            {
              label: '按新版本重做',
              impact: '基于该目录当前分支和测试配置重新开发、验收和写回，保留业务决策。'
            }
          ]
        }
        return this.save(i, '项目发生变化，等待选择')
      }
      p.applied = result === 'applied'
      p.ready = false
      i.status = 'passed'
      return this.save(
        i,
        p.applied ? '验收通过，已写回并核对 ' + p.files.length + ' 个文件' : '验收通过，已保留项目副本'
      )
    } catch (err) {
      i.status = 'blocked'
      return this.save(i, err instanceof ProjectError ? err.message : '写入未能完成，请核对原项目与副本')
    }
  }
  accept(i: Item, raw: unknown) {
    if(i.thread?.pulse)return this.attention.accept(i,raw)
    if(canRoute(i)&&i.thread&&raw&&typeof raw==='object'&&'tracking' in raw&&'content' in raw&&typeof raw.content==='string'&&raw.content.trim()&&raw.content.length<=32000){
      const {tracking,...rest}=raw
      this.attention.apply(i,tracking)
      raw=rest
    }
    this.db.prepare('DELETE FROM settings WHERE key=?').run('focus:'+i.id)
    if(canRoute(i)&&i.thread&&raw&&typeof raw==='object'&&'next' in raw){
      const {next,...response}=raw
      raw=response
      if(next==='search'&&!i.thread.focusId&&!i.thread.focusAction&&!isPrivate(i.spec.goal)&&allowPublic(i.spec.goal)&&!/https?:|我的|刚才|之前|我们|记忆|上次|公司|项目里|这个项目|私密|私人/i.test(i.spec.goal)){
        // Never pass model-written queries, private history or tool outputs into public search.
        this.db.prepare('DELETE FROM memory_snapshot WHERE item=?').run(i.id)
        i.thread.lookup=lookup(i.spec.goal)??{kind:'search'}
        i.status='queued'
        this.save(i,'正在查证公开资料')
        return
      }
      if(next==='read'||next==='write'||next==='file')i.thread.needs=next
    }
    if (i.project) {
      const rejection = (raw as { rejection?: string })?.rejection
      if (rejection) return this.rejectProject(i, rejection)
      if (i.stage === 'plan') {
        const response = raw as { reply: unknown; baseline: TestEvidence; planningError?: string }
        if (i.project.baseline) (i.project.previousBaselines ??= []).push(i.project.baseline)
        i.project.baseline = response.baseline
        if (blocksTest(response.baseline)) return this.blockTest(i, response.baseline)
        if (response.planningError) return this.error(i, response.planningError)
        raw = response.reply
      } else if (i.stage === 'work') {
        this.projectStep(i, raw as StepResult)
        i.errors = 0
        return
      }
    }
    if (i.stage === 'plan') {
      const p = responses.plan.parse(raw)
      if (
        p.steps.length < 1 ||
        p.steps.length > (i.project ? 4 : 6) ||
        p.steps.some((s) => !s.trim() || s.length > 500)
      )
        throw Error()
      const q =
        (i.project?.history.length ? undefined : i.spec.choice) ??
        (p.question.trim() ? question.parse({ question: p.question, options: p.options }) : null)
      if (q) {
        if (
          !i.project?.history.length &&
          i.spec.choice &&
          (p.options.length !== q.options.length ||
            p.options.some((o, j) => o.label !== q.options[j].label))
        )
          throw Error()
        if (!q.options[p.recommended] || !p.reason.trim()) throw Error()
        i.decision = { ...q, id: newId(), recommended: p.recommended, reason: p.reason.slice(0, 700) }
      }
      i.errors = 0
      i.plan = p.steps
      i.stage = 'work'
      i.status = q ? 'decision' : 'queued'
      this.save(i, q ? '已拟定计划，有一项选择需要你决定' : '计划就绪，继续生成成果')
    } else if (i.stage === 'work') {
      const chat=i.thread?.mode==='talk'||!!i.thread?.observation
      const text = responses.work.parse(chat?{content:(raw as {content?:unknown})?.content}:raw).content.trim()
      if (text.length > 32000 || (i.thread?.mode === 'talk' && !text)) throw Error()
      i.errors = 0
      i.results.push({ text, sha: hash(text), checks: [], time: this.now() })
      if (chat) {
        if(i.thread?.observation){
          const r=i.results.at(-1)!
          r.text='已核对运行变化与记忆。符合条件的文字成果会单独立项。'
          r.sha=hash(r.text)
        }
        this.db.exec('SAVEPOINT reflect')
        try{
          this.dialogue.mind.accept(i,raw)
        }catch{
          this.db.exec('ROLLBACK TO reflect')
          i.thread!.skipped=true
        }finally{this.db.exec('RELEASE reflect')}
        i.status = 'passed'
        this.save(i, i.thread?.observation?'已检查运行变化':'已回复')
        return
      }
      i.stage = 'review'
      i.status = 'queued'
      if (!text) this.verdict(i, [{ label: '非空成果', ok: false, detail: '请交付实际内容' }])
      else this.save(i, '候选成果已保存，等待独立验收')
    } else {
      const labels = i.project ? projectRubric(i) : rubric(i)
      const { checks } = responses.review.parse(raw)
      if (
        checks.length !== labels.length ||
        checks.some((c) => !c.evidence.trim() || c.evidence.length > 1800)
      )
        throw Error()
      i.errors = 0
      const review = checks.map((c, j) => ({ label: labels[j], ok: c.ok, detail: c.evidence }))
      if (i.project) {
        this.verifySnapshot(i)
        const r = i.results.at(-1)!
        if (hash(r.text) !== r.sha || !r.checks[0]?.ok) throw Error()
        r.checks = [r.checks[0], ...review]
        const failed = review.filter((c) => !c.ok)
        if (failed.length) {
          i.project.repairing = true
          this.projectRepair(i, failed.map((c) => c.label + ' · ' + c.detail).join('\n'))
        } else {
          i.project.ready = true
          i.status = 'queued'
          this.save(i, '验收通过，准备核对原项目版本')
        }
      } else this.verdict(i, review)
    }
  }
  // A returned value never commits a stale in-memory object. Always reload the owner.
  finish(id: string, attempt: string, value: unknown, failure?: string) {
    this.tx(() => {
      const i = this.get(id)
      if (i.attempt !== attempt) return
      if(i.thread?.sorting&&i.status==='running'){
        const sort=this.get(i.thread.sorting)
        if(sort.thread?.batch?.includes(id)&&this.now()-(sort.thread.received??0)<60000&&['queued','running'].includes(sort.status)&&!this.agentHold?.(sort)){
          this.heldReturns.set(attempt,{id,value,failure})
          return
        }
        delete i.thread.sorting
      }
      if (i.thread?.pulse?!this.attention.valid(i):this.dialogue.shouldStop(i)) i.status='stopped'
      const discarded = i.status === 'stopped' || i.status === 'paused' || !!i.thread?.amended
      this.db
        .prepare('UPDATE attempts SET ended=?,outcome=? WHERE id=?')
        .run(this.now(), discarded ? 'discarded' : failure ? 'error' : 'returned', attempt)
      delete i.attempt
      if(i.thread?.amended){
        delete i.thread.amended
        if(i.status==='running'){i.status='queued';this.save(i,'按补充要求重新排队');return}
      }
      if (discarded) {
        this.save(i, i.status === 'paused' ? '已暂停，本轮结果已丢弃' : '已终止，本轮结果已丢弃')
        return
      }
      if(i.thread?.batch){
        partition(this,i,failure?null:value)
        return
      }
      if (failure) {
        this.error(i, failure)
        return
      }
      try {
        this.accept(i, value)
      } catch (err) {
        if (i.project && err instanceof ProjectError) return this.rejectProject(i, err.message)
        this.error(i, '返回内容不符合约定')
      }
    })
  }
  reconcile() {
    const rows = this.db.prepare('SELECT * FROM attempts WHERE ended IS NULL').all()
    for (const a of rows) {
      const id = String(a.item),
        attempt = String(a.id)
      if (this.active.has(attempt)||this.heldReturns.has(attempt)) continue
      const i = this.get(id)
      if (!a.pid) {
        // A host can die between committing a launch intent and receiving its PID.
        // No process identity means only a complete saved receipt can settle it here.
        let receipt: unknown
        try {
          receipt = (i.project ? this.projects! : this.agent).recover?.(attempt)
        } catch {}
        if (receipt !== undefined && i.thread?.pulse?.web) { this.finish(id,attempt,undefined,"公开检索中断，未核实来源"); continue }
        if (receipt !== undefined) {
          this.finish(id, attempt, receipt)
          continue
        }
      }
      if (!a.pid || alive(Number(a.pid))) {
        if (i.status === 'running')
          this.tx(() => {
            i.status = 'uncertain'
            this.save(i, '正在核实中断前的执行，暂不重复派发')
          })
        continue
      }
      let result: unknown
      try {
        if(!i.thread?.pulse?.web)result = (i.project ? this.projects! : this.agent).recover?.(attempt)
      } catch {}
      this.finish(id, attempt, result, result === undefined ? '原执行已退出，未取得完整成果' : undefined)
    }
    for (const i of this.runnable('checking')) {
      if (!this.active.has(i.id))
        this.tx(() => {
          i.status = 'queued'
          this.save(i, '恢复未完成的本地验收')
        })
    }
  }
  lanes() {
    // Count child processes, including any recovered launch still being reconciled.
    const row = this.db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE json_extract(i.data,'$.thread.mode')='talk') AS chat
      FROM attempts a LEFT JOIN items i ON i.id=a.item WHERE a.ended IS NULL`).get()!
    return {work:Number(row.total)-Number(row.chat)+Number(this.inspecting), chat:Number(row.chat)}
  }
  tick() {
    if (this.stopped) return
    for(const [attempt,r] of [...this.heldReturns]){
      this.heldReturns.delete(attempt)
      this.finish(r.id,attempt,r.value,r.failure)
    }
    this.reconcile()
    if (this.paused) return
    this.dialogue.mind.flush(this)
    const lanes = this.lanes()
    const talking=new Set(this.db.prepare("SELECT json_extract(data,'$.thread.id') as room FROM items WHERE json_extract(data,'$.attempt') IS NOT NULL AND json_extract(data,'$.thread.mode')='talk'").all().map(r=>String(r.room)))
    for (const i of this.runnable('queued')) {
      if (i.attempt || this.active.has(i.id)) continue
      if(i.thread?.waiting){
        const leader=this.get(i.thread.waiting)
        if(leader.thread?.batch&&['running','queued','uncertain'].includes(leader.status))continue
        delete i.thread.waiting
        this.save(i,'独立处理')
      }
      if(i.thread?.pulse?!this.attention.valid(i):this.dialogue.shouldStop(i)){
        i.status='stopped'
        this.tx(()=>this.save(i,'主动准备已关闭或原有记忆已失效，停止这份计划'))
        continue
      }
      if (i.project?.ready) {
        this.tx(() => this.deliverProject(i))
        continue
      }
      if (i.stage === 'review' && i.spec.source) {
        this.check(i)
        continue
      }
      // Disabled agents do not consume an attempt, a project pacing slot or a retry.
      const hold = !i.project?.retest && this.agentHold?.(i)
      if (hold) {
        this.holdForAgent(i, hold)
        continue
      }
      const talk = i.thread?.mode === 'talk'
      const sorting=!!i.thread?.batch
      if(sorting?lanes.chat+lanes.work>=4:talk ? lanes.chat >= 2 || (talking.has(i.thread!.id)&&!i.thread?.separate) : lanes.work >= 2) continue
      const pace = i.project?.config.pace
      if (pace) {
        const now = this.now()
        const recent = this.db
          .prepare('SELECT started FROM attempts WHERE item=? AND started>? ORDER BY started DESC LIMIT ?')
          .all(i.id, now - pace.minutes * 60_000, pace.calls)
          .map((row) => Number(row.started))
          .reverse()
        const wait = windowWait(i, recent, now)
        if (wait) {
          this.tx(() => this.defer(i, wait))
          continue
        }
      }
      if (talk) {lanes.chat++;talking.add(i.thread!.id)}
      else lanes.work++
      this.dispatch(i)
    }
  }
  check(i: Item) {
    i.status = 'checking'
    this.tx(() => this.save(i, '在隔离环境对比原版和新版'))
    const epoch = i.rev
    this.active.set(i.id, new AbortController())
    verify(i)
      .then((checks) => {
        this.tx(() => {
          const fresh = this.get(i.id)
          if (fresh.rev === epoch) this.verdict(fresh, checks)
        })
      })
      .catch(() =>
        this.tx(() => {
          const fresh = this.get(i.id)
          if (fresh.rev === epoch) this.error(fresh, '本地检查器未能完成')
        })
      )
      .finally(() => this.active.delete(i.id))
  }
  dispatch(i: Item) {
    const attempt = newId(),
      ctrl = new AbortController()
    this.tx(() => {
      i.attempt = attempt
      i.status = 'running'
      i.due = 0
      if (i.wait) {
        this.save(i, '已自动恢复 · ' + i.wait.reason)
        delete i.wait
      }
      i.runs++
      this.db
        .prepare('INSERT INTO attempts(id,item,stage,started) VALUES (?,?,?,?)')
        .run(attempt, i.id, i.stage, this.now())
      const p = i.project
      this.save(
        i,
        !p
          ? i.thread?.mode === 'talk' ? '正在思考…' : i.thread?.observation ? '正在检查运行变化' : (i.origin==='手动协作'?'正在分工 · ':'Codex · ') + titles[i.stage]
          : i.stage === 'plan'
            ? '原版测试与项目规划'
            : i.stage === 'review'
              ? '独立复核代码和验收标准'
              : p.retest
                ? '重新验证已保存的候选快照'
                : p.repairing
                  ? '根据失败证据修复并复测'
                  : '开发 ' +
                    (p.completed.length + 1) +
                    '/' +
                    i.plan.length +
                    ' · ' +
                    i.plan[p.completed.length]
      )
    })
    this.active.set(attempt, ctrl)
    const runner = i.project ? this.projects! : this.agent
    const copy = structuredClone(i)
    if(copy.project && this.dialogue.enabled('ignorePreferences'))
      copy.projectPreferences=this.dialogue.knowledge.get(copy.project.identity,copy.project.branch)
    if(copy.thread?.inspection && !copy.thread.noLearning && this.dialogue.enabled('ignorePreferences')){
      const {identity,branch}=copy.thread.inspection
      copy.projectPreferences=this.dialogue.knowledge.get(identity,branch)
    }
    if(copy.thread?.batch)copy.segments=batchItems(this,copy).map(x=>x.spec.goal)
    else if(copy.thread?.pulse)copy.order=this.attention.order(copy)
    else if (copy.thread) {
      copy.context = this.dialogue.context(copy,true)
      if(canRoute(copy))this.attention.decorate(copy)
    }
    const run=async()=>{
      if(!copy.segments&&this.publicReader&&copy.thread?.lookup?.url){
        try{
          copy.evidencePage=await this.publicReader(copy.spec.goal,ctrl.signal)
        }catch{ /* Fall back to the provider's live search. */ }
        ctrl.signal.throwIfAborted()
        if(copy.evidencePage){
          const fresh=this.get(i.id)
          if(fresh.attempt!==attempt||!fresh.thread||fresh.status!=='running')throw Error('任务已更新')
          fresh.thread.sourceUrl=copy.evidencePage.url
          this.save(fresh,'已读取公开页面')
          if(plainRanking(copy.spec.goal))return rankingResult(copy.evidencePage)
        }
      }
      return runner.run(copy, ctrl.signal, (pid: number, provider?: string) => {
        this.db.prepare('UPDATE attempts SET pid=? WHERE id=?').run(pid, attempt)
        if (provider && i.origin === '手动协作') {
          const item = this.get(i.id)
          if (item.attempt === attempt && item.status === 'running')
            this.save(item, provider + ' · ' + (i.thread?.mode === 'talk' ? '正在回复' : i.thread?.observation ? '检查运行变化' : titles[i.stage]))
        }
      })
    }
    run().then(
        (result) => this.finish(i.id, attempt, result),
        (e) => this.finish(i.id, attempt, null, e instanceof Error ? e.message : '执行失败')
      )
      .finally(() => this.active.delete(attempt))
  }
}
