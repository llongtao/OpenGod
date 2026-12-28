// Focused probes for stablyai/orca@6923f82f125844dd76a00b83d4904753828230d7.
// Node 24.14.0. No network, no Orca account or application database.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'

const root = process.argv[2]
if (!root) throw Error('Usage: node docs/check-orca.mjs <orca-source-root>')
const orch = 'runtime/orchestration/'
function extract(path, sha, first, last, bindings = {}) {
  const bytes = readFileSync(join(root, 'src/main', path + '.ts'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, 'Source mismatch: ' + path)
  const code = bytes.toString().split('\n').slice(first - 1, last).join('\n')
  assert.match(code, /^export (?:async )?(?:function|class) /)
  const js = stripTypeScriptTypes(code.slice(7))
  return Function(...Object.keys(bindings), '"use strict"; return (' + js + ')')(...Object.values(bindings))
}
const OrchestrationError = extract(orch + 'orchestration-error', '2c100baefdc63c6f0d096a4cf614e5ce12c7324b4c34d69410a3bb4c5c90af6a', 1)
const unmetTaskDependencies = extract(orch + 'coordinator/dispatch/task-dispatch-refusal', '8bad9b814c8f34cc6773d4312cea02f31b77b21ecca51ae1a652a0d573a97de4', 50, 63)
const gate = (a, b) => extract(orch + 'db/decision-gates/decision-gate-store', '50def4f847d630ecbbbdf485e6825ab3e534728c723fca81735e5c88fdc96b64', a, b,
  { OrchestrationError, unmetTaskDependencies, DECISION_GATE_COLUMN_LIST: '*' })
const resolveGate = gate(119, 158)
const pick = extract('automations/dispatch/automation-restart-catch-up', '06817f3e031573176a16de758e56020d58a289a19171057d006909241f2afbcf', 13, 37)
const send = extract('bots/items/bot-item-owed-mail', 'f1c79e79050d382852a5f4fa7b9391ac7af70b10eae1c45981c63662cf11b1dc', 5, 32)
function setup(t, deps = []) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE decision_gates(id TEXT PRIMARY KEY, task_id TEXT, status TEXT, resolution TEXT, resolved_at TEXT, created_at INTEGER);
           INSERT INTO decision_gates VALUES ('a','t','pending',NULL,NULL,1),('b','t','pending',NULL,NULL,2);
           CREATE TABLE tasks(id TEXT PRIMARY KEY, status TEXT, deps TEXT);`)
  db.prepare("INSERT INTO tasks VALUES ('t','blocked',?)").run(JSON.stringify(deps))
  return { db, resolveGate, getGate: gate(207,212), listGates: gate(173,205), timeoutGate: gate(160,171),
    getTask: id => db.prepare('SELECT * FROM tasks WHERE id=?').get(id),
    updateTaskStatus: (id, state) => db.prepare('UPDATE tasks SET status=? WHERE id=?').run(state,id) }
}
test('Only the last answer releases a task. Even a negative string counts as a resolution.', t => {
  const s = setup(t)
  s.resolveGate('a','yes')
  assert.equal(s.getTask('t').status,'blocked')
  s.resolveGate('b','reject')
  assert.equal(s.getTask('t').status,'ready')
})
test('Unmet dependencies keep an answered task pending', t => {
  const s = setup(t,['upstream'])
  s.resolveGate('a','yes')
  s.resolveGate('b','yes')
  assert.equal(s.getTask('t').status,'pending')
})
test('Replay is idempotent, conflicting answer fails, late timeout preserves answer', t => {
  const s = setup(t)
  const first = s.resolveGate('a','yes')
  assert.deepEqual(s.resolveGate('a','yes'),first)
  assert.throws(() => s.resolveGate('a','no'),{code:'answer_conflict'})
  assert.deepEqual(s.timeoutGate('a'),first)
})
test('Restart selection skips disabled, superseded and dispatching schedules', () => {
  const run = (automationId, scheduledFor, status) => ({automationId,scheduledFor,status,trigger:'scheduled'})
  const automations = ['A','B','C'].map(id => ({id, enabled:id !== 'C'}))
  const current = run('A', 2,'pending')
  const rows = [run('A',1,'pending'), current, run('B',1,'pending'),run('B',2,'dispatching'),run('C',1,'pending')]
  assert.deepEqual([...pick(automations,rows)],[['A',current]])
})
test('One failed mail does not prevent marking the next one sent', async () => {
  const marked = [], errors = []
  const mails = [1,2].map(id => ({changes:[{event:{id}}]}))
  await send({owedMail: async cursor => cursor ? {through:null} : {through:2,mails},
    markMailSent: async ids => marked.push(...ids)}, async m => {
      if (m === mails[0]) throw Error('synthetic')
      return true
    }, e => errors.push(e.message))
  assert.deepEqual(errors,['synthetic'])
  assert.deepEqual(marked,[2])
})
test('Successful worker report triggers dependent promotion in the settlement function', () => {
  const promoted = [], transitions = []
  const settle = extract(orch + 'db/dispatch-context/attempt-task-settlement', 'dab16d3622f12b385d0ca0b1617e9c64c1d80abc2f7a688840ac3af5bd7979fb', 16,49,
    {transitionLifecycleWithDb: (_, update) => { transitions.push(update.to); return {changed:true} }})
  for (const outcome of ['failed','succeeded']) {
    settle({promoteReadyTasks: id => promoted.push(id)}, {taskId:outcome,outcome,result:'report',from:'dispatched'})
  }
  assert.deepEqual(transitions,['failed','completed'])
  assert.deepEqual(promoted,['succeeded'])
})
