import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  realpathSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine, Conflict } from '../server/engine.ts'
import { inspectProject, startProject, validateCommand } from '../server/project-files.ts'
import { projectRubric } from '../server/project-run.ts'
import type { Item } from '../server/domain.ts'
import { runTest } from '../server/project-test.ts'

const mac = { skip: process.platform !== 'darwin' }
const spec = { title: '计算', goal: '让两倍函数生效', criteria: ['不改接口'] }
const done = { summary: '处理两倍', options: [], question: '', recommended: 0, reason: '' }
const fixed = 'module.exports=x=>x*2\n'
const broken = 'module.exports=x=>x\n'
function setup(
  t: TestContext,
  work: (dir: string, i: Item, n: number) => unknown,
  apply = true,
  rejectFirstReview = false
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'og-project-'))),
    store = join(dir, 'service'),
    root = join(dir, '项目 demo')
  mkdirSync(root)
  mkdirSync(store)
  writeFileSync(join(root, 'double.js'), broken)
  writeFileSync(join(root, 'double.test.js'), "require('node:assert').equal(require('./double')(2),4)")
  writeFileSync(join(root, '.gitignore'), 'local/\n')
  mkdirSync(join(root, 'local'))
  writeFileSync(join(root, 'local', 'ignore.txt'), 'ignore')
  writeFileSync(join(root, '.env'), 'synthetic')
  symlinkSync(store, join(root, 'link'))
  const { fingerprint } = inspectProject(root, store)
  const config = { root, command: 'node --test', apply, fingerprint }
  let n = 0
  const db = new Engine(
    ':memory:',
    {
      run: async (i) => {
        const cwd = join(store, 'runs', i.attempt!, 'work')
        if (i.stage === 'plan')
          return { steps: ['修复两倍'], options: [], question: '', recommended: 0, reason: '' }
        if (i.stage === 'review')
          return {
            checks: projectRubric(i).map(() => ({
              ok: !rejectFirstReview || i.results.length > 1,
              evidence:
                rejectFirstReview && i.results.length === 1
                  ? '需要补上零值测试'
                  : 'double.js 第 1 行返回两倍'
            }))
          }
        return work(cwd, i, ++n) ?? done
      }
    },
    store
  )
  t.after(() => {
    db.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const { id } = db.create(spec, '1', '测试', config)
  const get = () => db.get(id)
  const until = async (fn: (item: Item) => boolean) => {
    const end = Date.now() + 12000
    while (!fn(get()) && Date.now() < end) {
      db.tick()
      await sleep(15)
    }
    assert.ok(fn(get()), get().status + ' ' + get().note)
    return get()
  }
  return {
    store,
    root,
    config,
    db,
    id,
    until,
    get,
    read: () => readFileSync(join(root, 'double.js'), 'utf8')
  }
}

test('原版失败，保护已有测试，真实复测失败后自动修复并核实补丁', mac, async (t) => {
  const feedback: string[] = []
  const { db, config, get, until, read } = setup(t, (cwd, i, n) => {
    feedback.push(i.feedback)
    if (n === 1) writeFileSync(join(cwd, 'double.test.js'), '')
    else {
      writeFileSync(join(cwd, 'double.js'), n === 2 ? 'module.exports=x=>1' : fixed)
      writeFileSync(join(cwd, 'new.test.js'), "require('node:assert').equal(require('./double')(0),0)\n")
    }
  })
  assert.throws(() => db.create(spec, '2', '测试', config), Conflict)
  for (const file of ['local/ignore.txt', '.env', 'link'])
    assert.equal(existsSync(join(get().project!.base, file)), false)
  const i = await until((i) => i.status === 'passed')
  assert.equal(i.project!.baseline?.ok, false)
  assert.deepEqual(
    i.project!.tests.map((x) => x.ok),
    [false, true]
  )
  assert.match(feedback[1], /已有测试/)
  assert.match(feedback[2], /AssertionError/)
  assert.equal(read(), fixed)
  assert.equal(i.project!.applied, true)
  execFileSync('git', ['apply', '--check', '-'], { cwd: i.project!.base, input: i.results.at(-1)!.text })
})

test('开发中询问不保留试写，确认后继续，写回遇到外部编辑时保留两边', mac, async (t) => {
  const { id, root, db, until, read } = setup(t, (cwd, i, n) => {
    if (n === 1) {
      writeFileSync(join(cwd, 'discard.js'), 'discard')
      return {
        ...done,
        question: '乘几倍？',
        recommended: 0,
        reason: '符合目标',
        options: [
          { label: '两倍', impact: '乘二' },
          { label: '三倍', impact: '乘三' }
        ]
      }
    }
    writeFileSync(join(cwd, 'double.js'), fixed)
  })
  const pending = await until((i) => i.status === 'decision')
  assert.equal(read(), broken)
  db.answer(id, pending.decision!.id, 0)
  const ready = await until((i) => !!i.project?.ready)
  assert.equal(ready.project!.history.length, 1)
  assert.deepEqual(ready.project!.files, ['double.js'])
  writeFileSync(join(root, 'double.js'), 'external')
  const conflict = await until((i) => i.status === 'decision')
  assert.equal(conflict.project!.resolution, 'conflict')
  const final = db.answer(id, conflict.decision!.id, 0)
  assert.equal(final.status, 'passed')
  assert.equal(final.project!.applied, false)
  assert.equal(read(), 'external')
  assert.equal(readFileSync(join(final.project!.snapshot, 'double.js'), 'utf8'), fixed)
})

test('连续三次失败转决策，终止后不交付', mac, async (t) => {
  const { id, db, until, read } = setup(t, (cwd) => {
    writeFileSync(join(cwd, 'double.js'), 'module.exports=x=>0')
  })
  const i = await until((i) => i.status === 'decision')
  assert.equal(i.project!.tests.length, 3)
  assert.equal(i.project!.resolution, 'retry')
  assert.equal(db.answer(id, i.decision!.id, 1).status, 'stopped')
  assert.equal(read(), broken)
})
test('隔离命令无法修改原项目，零测试不能通过', mac, async (t) => {
  const { root, store, get, read } = setup(t, () => done)
  const base = get().project!.base
  const execute = () =>
    runTest(base, join(store, 'test-run'), store, 'node --test', new AbortController().signal, () => {})
  rmSync(join(base, 'double.test.js'))
  assert.equal((await execute()).ok, false)
  writeFileSync(
    join(base, 'write.test.js'),
    "require('node:fs').writeFileSync(" + JSON.stringify(join(root, 'double.js')) + ",'outside')"
  )
  const run = await execute()
  assert.equal(run.ok, false)
  assert.match(run.output, /EPERM|EACCES/)
  assert.equal(read(), broken)
})
test('拒绝拼接命令和部署', () => {
  for (const c of [
    'bash -c foo',
    'npm test && echo hi',
    'npm run deploy',
    'node --test ../outside',
    'npm install'
  ])
    assert.throws(() => validateCommand(c))
})

test('测试绿色但复核拒绝，按评审意见修正，仅保留副本', mac, async (t) => {
  const { until, read } = setup(
    t,
    (cwd, i) => {
      writeFileSync(join(cwd, 'double.js'), fixed)
      if (i.feedback?.includes('零值测试'))
        writeFileSync(
          join(cwd, 'zero.test.js'),
          "require('node:assert').equal(require('./double')(0),0)"
        )
    },
    false,
    true
  )
  const i = await until((i) => i.status === 'passed')
  assert.deepEqual(
    i.project!.tests.map((x) => x.ok),
    [true, true]
  )
  assert.equal(i.results[0].checks[1].ok, false)
  assert.ok(i.project!.files.includes('zero.test.js'))
  assert.equal(i.project!.applied, false)
  assert.equal(read(), broken)
})

test('选择基于更新后的项目重做时重新跑基线，保留新内容', mac, async (t) => {
  const { until, root, id, db, read } = setup(t, (cwd) => {
    writeFileSync(join(cwd, 'double.js'), fixed)
  })
  await until((i) => !!i.project?.ready)
  writeFileSync(join(root, 'package.json'), '{"private":true}')
  writeFileSync(join(root, 'user.txt'), 'new')
  const i = await until((i) => i.status === 'decision')
  assert.equal(db.answer(id, i.decision!.id, 1).stage, 'plan')
  const final = await until((i) => i.status === 'passed')
  assert.equal(read(), fixed)
  assert.equal(final.results.length, 2)
  assert.equal(readFileSync(join(root, 'user.txt'), 'utf8'), 'new')
  assert.equal(readFileSync(join(final.project!.base, 'user.txt'), 'utf8'), 'new')
})
test('已验收副本被改写，拒绝交付', mac, async (t) => {
  const { until, read } = setup(t, (cwd) => {
    writeFileSync(join(cwd, 'double.js'), fixed)
  })
  const ready = await until((i) => !!i.project?.ready)
  writeFileSync(join(ready.project!.snapshot, 'double.js'), 'modified')
  await until((i) => i.status === 'blocked')
  assert.equal(read(), broken)
})

test('同目录长期标准随事项提交，跨事项继承、显式清除、拒绝过期表单且历史不变', (t) => {
  const { db, config, id, get } = setup(t, () => {})
  const identity = get().project!.identity
  db.action(id, get().rev, 'stop')
  const original = db.projectStandards(identity)
  const lines = ['保留旧数据', '新增字段提供默认值']
  const form = { ...config, standards: { previous: original.previous, lines } }
  const a = db.create(spec, 'standards-a', '创建', form)
  assert.deepEqual(a.project!.standards, lines)
  assert.equal(db.create(spec, 'standards-a', '创建', form).id, a.id)
  assert.deepEqual(db.projectStandards('another').lines, [])
  db.action(a.id, a.rev, 'stop')
  assert.throws(() => db.create(spec, 'stale', '创建', form), /已更新/)
  const b = db.create(spec, 'standards-b', '创建', config)
  assert.deepEqual(b.project!.standards, lines)
  assert.deepEqual(projectRubric(b).slice(-2), lines.map((line) => '项目长期标准 · ' + line))
  db.action(b.id, b.rev, 'stop')
  const change = { previous: db.projectStandards(identity).previous, lines: [] }
  const c = db.create(spec, 'standards-c', '创建', { ...config, standards: change })
  assert.deepEqual(c.project!.standards, [])
  assert.deepEqual(db.projectStandards(identity).lines, [])
  assert.deepEqual(db.get(a.id).project!.standards, lines)
})

test('复测通过也不能跳过长期标准，独立评审缺项或驳回时不写回', mac, async (t) => {
  const { db, get, until, read } = setup(t, (cwd) => {
    writeFileSync(join(cwd, 'double.js'), fixed)
  })
  const created = get()
  created.project!.standards = ['零值兼容']
  db.save(created, '给本用例设置长期标准')
  const i = await until((item) => item.stage === 'review' && item.status === 'queued')
  const checks = projectRubric(i).map(() => ({ ok: true, evidence: 'double.js 第 1 行' }))
  assert.throws(() => db.accept(i, { checks: checks.slice(0, -1) }))
  checks[checks.length - 1] = { ok: false, evidence: '缺少零值回归用例' }
  db.accept(i, { checks })
  assert.equal(i.project!.tests.at(-1)?.ok, true)
  assert.equal(i.project!.ready, false)
  assert.equal(i.stage, 'work')
  assert.match(i.feedback, /项目长期标准 · 零值兼容/)
  assert.equal(read(), broken)
})
import { PatrolHost } from '../server/patrol-host.ts'
import { Codex } from '../server/codex.ts'

test('自主巡检双重复现，固定反例不随开发变动，错误修复退回再验证后自动交付', mac, async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'og-scan-')))
  const root = join(dir, 'project'), store = join(dir, 'store')
  mkdirSync(root)
  mkdirSync(store)
  writeFileSync(join(root, 'x.cjs'), 'module.exports=x=>x')
  writeFileSync(join(root, 'x.test.cjs'), "require('node:assert').equal(require('./x.cjs')(0),0)")
  const witness = "import test from 'node:test';import assert from 'node:assert/strict';import f from './x.cjs';test('double',()=>assert.equal(f(2),4))"
  let version = 0, calls = 0
  const agent = new Codex(join(store, 'runs'))
  agent.discover = async () => {
    calls++
    return { found: true, impact: 'wrong_outcome', frequency: 'normal', consequence: '所有非零输入的结果错误', title: '翻倍', evidence: '输入 2 应返回 4', expected: '修复翻倍', witness }
  }
  agent.run = async (item) => {
    if (item.stage === 'plan') return { question:'', options:[], reason:'', recommended:0, steps: ['修复'] }
    if (item.stage === 'review')
      return { checks: projectRubric(item).map(() => ({ok: true, evidence: 'x.cjs 第 1 行'})) }
    writeFileSync(join(store, 'runs', item.attempt!, 'work', 'x.cjs'), 'module.exports=x=>x*' + (++version === 1 ? 3 : 2))
    return done
  }
  const engine = new Engine(':memory:', agent, store)
  t.after(() => { engine.db.close(); rmSync(dir, {recursive:true, force:true}) })
  const host = new PatrolHost(engine)
  const meta = host.inspect(root)
  const scan = (audit: boolean) => host.check(root, meta.digest, audit, new AbortController().signal)
  assert.equal((await scan(false)).kind, 'clean')
  assert.equal(calls, 0)
  const found = await scan(true)
  assert.equal(found.kind, 'confirmed')
  assert.equal(calls, 1)
  if (found.kind !== 'confirmed') throw Error('missing confirmation')
  const id = found.submit('test-run', true)
  assert.equal(host.busy(root), true)
  const until = Date.now() + 20000
  while (engine.get(id).status !== 'passed' && Date.now() < until) {
    engine.tick()
    await sleep(20)
  }
  const item = engine.get(id)
  assert.equal(item.status, 'passed', item.note)
  assert.equal(item.origin, '自主巡检')
  assert.equal(item.project!.discovery!.witness, witness)
  assert.deepEqual(item.project!.tests.map(t=>t.witness?.ok), [false, true])
  assert.equal(item.repairs, 1)
  assert.equal(readFileSync(join(root, 'x.cjs'), 'utf8'), 'module.exports=x=>x*2')
  assert.ok(!existsSync(join(root, 'opengod-witness.test.mjs')))
  item.project!.tests.at(-1)!.witness!.sha = 'changed'
  assert.throws(()=>engine.verifySnapshot(item), /巡检反例/)
  const green = await host.check(root, host.inspect(root).digest, true, new AbortController().signal)
  assert.equal(green.kind, 'unverified')
  assert.equal(engine.list().length, 1)
  writeFileSync(join(root, 'x.test.cjs'), "require('node:assert').equal(require('./x.cjs')(2),5)")
  const failure = await host.check(root, host.inspect(root).digest, false, new AbortController().signal)
  assert.equal(failure.kind, 'confirmed')
  if (failure.kind !== 'confirmed') throw Error()
  assert.equal(failure.source, 'suite')
  writeFileSync(join(root, 'x.cjs'), 'module.exports=()=>5')
  assert.throws(()=>failure.submit('new-run', true), /变动/)
  assert.equal(engine.list().length, 1)
})

import { preparePatrol, prepareDeps, removeTree } from '../server/project-io.ts'

test('巡检固定依赖快照，测试副本独立，移交时不再次取原目录的依赖', mac, async (t) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patrol-io-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const store = join(folder, 'store'),
    root = join(folder, 'app')
  mkdirSync(store)
  const dep = 'node_modules/lib/index.cjs'
  mkdirSync(dirname(join(root, dep)), { recursive: true })
  writeFileSync(join(root, dep), 'module.exports=1')
  writeFileSync(join(root, 'app.test.cjs'), "require('node:test')('case',()=>{})")
  const info = inspectProject(root, store)
  const config = { root, fingerprint: info.fingerprint, apply: false, command: info.defaultCommand }
  const probe = await preparePatrol(store, 'probe', config)
  const frozen = dirname(probe.base)
  const tmp = join(folder, 'check')
  await prepareDeps(frozen, tmp)
  writeFileSync(join(tmp, dep), 'module.exports=0')
  writeFileSync(join(root, dep), 'module.exports=2')
  const item = startProject(store, 'item', config, frozen)
  assert.equal(readFileSync(join(dirname(item.base), dep), 'utf8'), 'module.exports=1')
  assert.equal(item.baseDigest, probe.baseDigest)
  await removeTree(frozen)
  await removeTree(tmp)
  assert.ok(!existsSync(tmp))
  assert.equal(readFileSync(join(root, dep), 'utf8'), 'module.exports=2')
})

import { randomUUID as createTestId } from 'node:crypto'
import { statSync as testStat, linkSync as testLink } from 'node:fs'
import { careHost, eligibleCaches } from '../server/care-host.ts'

test('主动照看只优化本安装已结束任务的相同缓存文件，副本保持独立', mac, async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'care-deps-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const items: Item[] = []
  function job(status: Item['status'], root = process.cwd()) {
    const id = createTestId()
    const path = join(home, 'projects', id)
    const dir = join(path, 'node_modules')
    mkdirSync(dir, { recursive: true })
    items.push({ id, status, project: { base: join(path, 'base'), config: {root} } } as Item)
    return dir
  }
  const a=job('passed'), b=job('stopped'), c=job('running'), d=job('passed','/different')
  const caches=eligibleCaches(items,home)
  assert.deepEqual(caches,[a,b].sort())
  const data=Buffer.alloc(512*1024,7)
  for (const dir of [a,b,c,d]) {
    writeFileSync(join(dir,'match.js'),data)
    writeFileSync(join(dir,'diff.js'),Buffer.alloc(data.length,dir===a?1:2))
    writeFileSync(join(dir,'other.txt'),data)
    symlinkSync(join(c,'match.js'),join(dir,'linked.js'))
    testLink(join(dir,'other.txt'),join(dir,'hard.js'))
  }
  const frozen=[join(c,'match.js'),join(d,'match.js'),join(a,'diff.js'),join(b,'diff.js'),join(b,'hard.js')]
  const ids=()=>frozen.map(f=>testStat(f).ino)
  const initial=ids()
  const host=careHost({store:home,list:()=>items} as unknown as Engine)
  const stop=new AbortController()
  stop.abort()
  await assert.rejects(host.compact(stop.signal))
  const result=await host.compact(new AbortController().signal)
  assert.equal(result.files,1)
  assert.equal(result.bytes,data.length)
  assert.equal(result.skipped,0)
  assert.deepEqual(ids(),initial)
  assert.notEqual(testStat(join(a,'match.js')).ino,testStat(join(b,'match.js')).ino)
  for (const dir of [a,b]) assert.deepEqual(readFileSync(join(dir,'match.js')),data)
  writeFileSync(join(a,'match.js'),'changed')
  assert.deepEqual(readFileSync(join(b,'match.js')),data)
})


test('历史驱动巡检会核实多个问题，单个反例通过不能写回整批修复',mac,async t=>{
 const dir=realpathSync(mkdtempSync(join(tmpdir(),'og-batch-')))
 const root=join(dir,'game'),store=join(dir,'store')
 mkdirSync(root);mkdirSync(store)
 writeFileSync(join(root,'functions.cjs'),'module.exports=[x=>x,x=>x]')
 writeFileSync(join(root,'unit.test.cjs'),"require('node:assert').equal(require('./functions.cjs')[0](0),0)")
 const agent=new Codex(join(store,'runs'))
 const candidates=[0,1].map(n=>({
  title:['发放双份奖励','发放三份奖励'][n],impact:'wrong_outcome',frequency:'normal',consequence:'奖励缺失',evidence:'计算器输出',expected:'按倍率发放',related:[1],
  witness:`import test from 'node:test';import assert from 'node:assert/strict';import f from './functions.cjs';test('reward ${n}',()=>assert.equal(f[${n}](1),${n+2}))`
 }))
 agent.discover=async()=>({insights:[{refs:[1],priority:'多份奖励按倍率发放'}],candidates})
 const engine=new Engine(':memory:',agent,store)
 t.after(()=>{engine.db.close();rmSync(dir,{recursive:true,force:true})})
 const host=new PatrolHost(engine)
 host.historyReader=async()=>({sessions:1,excerpts:['奖励不应缺失']})
 const signal=new AbortController().signal
 const found=await host.check(root,host.inspect(root).digest,true,signal,undefined,learning=>assert.equal(learning.messages,1))
 if(found.kind!=='confirmed')throw Error(found.note)
 const item=engine.get(found.submit('batch',false))
 const d=item.project!.discovery!
 assert.equal(d.confirmations.length,4)
 assert.deepEqual(JSON.parse(d.witness!),candidates.map(c=>c.witness))
 const probe=()=>runTest(root,join(dir,'probe'),store,'node --test opengod-witness.test.mjs',signal,()=>{},30000,d.witness)
 writeFileSync(join(root,'functions.cjs'),'module.exports=[x=>x*2,x=>x]')
 assert.equal((await probe()).classification,'code')
 writeFileSync(join(root,'functions.cjs'),'module.exports=[x=>x*2,x=>x*3]')
 assert.equal((await probe()).ok,true)
})
