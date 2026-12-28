import assert from 'node:assert/strict'
import test from 'node:test'
import type { Item, Status } from '../server/domain.ts'
import { buildRunCenter } from '../web/run-center.ts'

function local(title: string, root: string, updated: number, status: Status = 'queued') {
  return {
    id: title,
    spec: { title },
    created: 10,
    updated,
    stage: 'work',
    status,
    due: 0,
    project: { config: { root } }
  } as Item
}

test('只统计本地项目，按完整路径分组，两级按最近活动排序，筛选保留概览', () => {
  const a = local('旧', '/A/app', 20)
  const b = local('中', '/B/app', 30, 'decision')
  const c = local('New', '/A/app', 40, 'checking')
  const items = Object.freeze([a, b, c, { ...c, project: undefined }])
  const view = buildRunCenter(items, 50)
  assert.deepEqual(view.overview, {
    projects: 2,
    total: 3,
    running: 1,
    queued: 1,
    waiting: 0,
    decision: 1,
    attention: 0,
    passed: 0,
    paused: 0,
    stopped: 0
  })
  assert.deepEqual(
    view.groups.map((g) => g.rows.map((r) => r.item.id)),
    [['New', '旧'], ['中']]
  )
  const filtered = buildRunCenter(items, 50, { query: ' /a/', status: 'queued' })
  assert.deepEqual(filtered.overview, view.overview)
  assert.equal(filtered.resultCount, 1)
  assert.equal(filtered.groups[0].rows[0].item, a)
  assert.equal(buildRunCenter(items, 50, { query: 'new' }).resultCount, 1)
  assert.deepEqual(buildRunCenter(items, 50, { status: 'attention' }).groups, [])
  assert.equal(buildRunCenter([], 50).overview.projects, 0)
})

test('等待到期仍待派发，倒计时不为负，暂停忽略残留等待', () => {
  const i = local('开发', '/a', 20)
  i.wait = { kind: 'quota', due: 100, reason: '限额' }
  const row = (now: number) => buildRunCenter([i], now).groups[0].rows[0]
  assert.equal(row(90).status, 'waiting')
  assert.deepEqual(row(90).wait, { ...i.wait, expired: false, remainingMs: 10 })
  assert.equal(row(100).wait?.expired, true)
  assert.equal(row(120).wait?.remainingMs, 0)
  assert.equal(row(120).status, 'waiting')
  i.status = 'paused'
  assert.equal(row(120).wait, undefined)
  i.status = 'queued'
  i.wait = undefined
  i.due = 150
  i.note = '稍后重试'
  assert.equal(row(120).wait?.reason, i.note)
  assert.equal(row(120).wait?.remainingMs, 30)
})

test('提取进度、调用及最后复测，固定终态耗时，兼容旧记录', () => {
  const i = local('修复', '/a', 60, 'passed')
  i.plan = ['一', '二']
  i.runs = 5
  i.project!.completed = ['完成一']
  const old = { ok: false, code: 1, output: '', elapsed: 2 }
  i.project!.tests = [old, { ...old, classification: 'environment' }]
  const row = () => buildRunCenter([i], 100).groups[0].rows[0]
  const r = row()
  assert.deepEqual(
    [r.stage, r.completed, r.total, r.calls, r.elapsedMs, r.latestTest],
    ['开发', 1, 2, 5, 50, '环境故障']
  )
  i.project!.tests = [old]
  assert.equal(row().latestTest, '未通过（旧记录）')
  const view = buildRunCenter(
    [local('甲', '/a', 20, 'blocked'), local('乙', '/a', 30, 'uncertain')],
    100
  )
  assert.equal(view.overview.attention, 2)
  const legacy = view.groups[0].rows[0]
  assert.deepEqual(
    [legacy.elapsedMs, legacy.completed, legacy.calls, legacy.latestTest],
    [90, 0, 0, '暂无复测记录']
  )
})
