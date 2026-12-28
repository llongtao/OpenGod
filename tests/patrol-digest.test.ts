import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost, ScanResult } from '../server/patrol-host.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

for (const scenario of ['same', 'branch', 'change', 'rollback']) {
  test('已确认版本只检查一次，提交前核对授权及摘要 · ' + scenario, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const input = { root: '/mock', fingerprint: 'a'.repeat(64), audit: false, apply: false }
    const info = { ...input, identity: 'original', branch: 'main', digest: 'A' }
    const checks: string[] = []
    const submissions: unknown[] = []
    let busy = false
    const host = {
      engine: { db, list: () => [] },
      inspect: () => info,
      busy: () => busy,
      async check(_root: string, digest: string): Promise<ScanResult> {
        checks.push(digest)
        if (digest === 'B') return { kind: 'clean', note: '' }
        return {
          kind: 'confirmed', source: 'suite', note: '',
          submit(id, apply) {
            submissions.push([id, apply, digest])
            return 'item'
          }
        }
      }
    } as unknown as PatrolHost
    let patrol = new Patrol(host)
    const rollback = scenario === 'rollback'
    const { id } = patrol.start(rollback ? { ...input, repeat: true } : input)
    patrol.tick()
    if (rollback) info.digest = 'B'
    else busy = true
    await flush()
    assert.deepEqual(submissions, [])
    assert.equal(patrol.list()[0].status, 'queued')
    if (rollback) {
      patrol.close()
      patrol = new Patrol(host)
    }
    if (scenario === 'branch') info.branch = 'other'
    if (scenario === 'change') info.digest = 'B'
    busy = false
    patrol.tick()
    await flush()
    info.digest = 'A'
    t.mock.timers.tick(60_000)
    patrol.tick()
    await flush()
    assert.deepEqual(checks, rollback || scenario === 'change' ? ['A', 'B'] : ['A'])
    assert.deepEqual(submissions, scenario === 'same' ? [[id, false, 'A']] : [])
    assert.equal(patrol.list()[0].status, scenario === 'same' ? 'tracking' :
      scenario === 'branch' ? 'stopped' : 'clean')
    assert.equal(patrol.list()[0].active, rollback || scenario === 'same')
  })
}
