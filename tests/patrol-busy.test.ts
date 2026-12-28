import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Patrol } from '../server/patrol.ts'
import type { PatrolHost, ScanResult } from '../server/patrol-host.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

for (const scenario of ['clean', 'restart', 'confirmed', 'change', 'branch', 'stop']) {
  test('持续巡检完成时宿主繁忙，恢复时核验并复用结果 · ' + scenario, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 })
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const input = { root: '/mock', fingerprint: 'a'.repeat(64), repeat: true, audit: true, apply: true }
    const info = { ...input, identity: 'original', branch: 'main', digest: 'one' }
    let busy = false
    const calls: string[] = []
    const submitted: unknown[] = []
    const host = {
      engine: { db, list: () => [] },
      busy: () => busy,
      inspect: () => info,
      async check(_root: string, digest: string): Promise<ScanResult> {
        calls.push(digest)
        if (scenario === 'clean' || scenario === 'restart' || digest === 'two')
          return { kind: 'clean', note: 'PRIVATE' }
        return { kind: 'confirmed', note: 'PRIVATE', source: 'audit', submit(id: string, apply: boolean) {
          submitted.push([id, apply, digest])
          return 'issue'
        } }
      }
    } as unknown as PatrolHost
    let patrol = new Patrol(host)
    const { id } = patrol.start(input)
    patrol.tick()
    busy = true
    await flush()
    patrol.tick()
    assert.equal(patrol.list()[0].status, 'queued')
    assert.deepEqual(submitted, [])
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT data FROM patrols').all()), /PRIVATE/)
    if (scenario === 'restart') {
      patrol.close()
      patrol = new Patrol(host)
    }
    if (scenario === 'change') info.digest = 'two'
    if (scenario === 'branch') info.branch = 'other'
    if (scenario === 'stop') patrol.stop(id)
    busy = false
    patrol.tick()
    await flush()
    t.mock.timers.tick(60_000)
    patrol.tick()
    await flush()
    assert.deepEqual(calls, scenario === 'change' ? ['one', 'two'] : ['one'])
    assert.deepEqual(submitted, scenario === 'confirmed' ? [[id, true, 'one']] : [])
    const stopped = scenario === 'stop' || scenario === 'branch'
    assert.equal(patrol.list()[0].status, stopped ? 'stopped' : scenario === 'confirmed' ? 'tracking' : 'clean')
    patrol.close()
  })
}
