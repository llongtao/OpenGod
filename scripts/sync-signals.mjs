// Receives one JSON array via stdin only. Never echo connector data, errors or credentials.
const base = 'http://127.0.0.1:5279/api/'
const stdin = process.stdin
async function readBatches() {
  if (stdin.isTTY) {
    stdin.setRawMode(true)
    console.log('READY')
  }
  stdin.setEncoding('utf8')
  let raw = ''
  for await (const chunk of stdin) {
    raw += chunk
    if (raw.length > 96000 || raw.includes('\x03')) throw Error()
    if (stdin.isTTY && raw.includes('\n')) break
  }
  const batches = JSON.parse(raw)
  if (
    !Array.isArray(batches) ||
    batches.length < 1 ||
    batches.length > 2 ||
    new Set(batches.map((b) => b.source)).size !== batches.length ||
    batches.some((b) => !['Gmail', 'Google 日历'].includes(b.source) || JSON.stringify(b).length > 48000)
  )
    throw Error()
  return batches.sort((a, b) => Number(a.source === 'Gmail') - Number(b.source === 'Gmail'))
}
async function main() {
  const session = await (await fetch(base + 'session', { redirect: 'error' })).json()
  const headers = {
    'x-opengod': session.key,
    origin: new URL(base).origin,
    'content-type': 'application/json'
  }
  async function request(path, opts = {}) {
    const res = await fetch(base + path, { headers, redirect: 'error', ...opts })
    if (!res.ok) throw Error()
    return res.json()
  }
  const state = await request('sense/status')
  if (process.argv[2] === '--status' || !state.enabled || state.paused) {
    console.log(JSON.stringify({ enabled: state.enabled, paused: state.paused }))
    return
  }
  for (const batch of await readBatches()) {
    const result = await request('sense/sync', { method: 'POST', body: JSON.stringify(batch) })
    console.log(JSON.stringify({ source: batch.source, scanned: result.scanned, kept: result.kept }))
  }
}
try {
  await main()
} catch {
  console.error('同步未完成，请检查本地服务、开关或输入格式。')
  process.exitCode = 1
} finally {
  if (stdin.isTTY && !stdin.destroyed) stdin.setRawMode(false)
  stdin.unref?.()
}
