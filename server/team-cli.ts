import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { existsSync, lstatSync, readdirSync, mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { join, delimiter, isAbsolute } from 'node:path'
import { createInterface } from 'node:readline'
import { cleanEnv, command } from './codex.ts'
import type { Meter } from './meter.ts'
import { usageOf } from './meter.ts'
import { z } from 'zod'
import { prompt, responseFor, type Item } from './domain.ts'
export type Provider = 'codex' | 'gemini' | 'devin'
export type Availability = {
  ready: boolean
  detail: string
  at: number
  remaining?: number
  model?: string
}
const devinRoot = () => join(homedir(), '.opengod-devin')
const model = 'swe-2-1-medium'
const gemini = 'gemini-4-neon-low'
function cli(name: 'devin' | 'agy') {
  const exe = process.platform === 'win32' ? name + '.exe' : name
  for (const dir of [join(homedir(), '.local', 'bin'), ...(process.env.PATH ?? '').split(delimiter)]) {
    if (isAbsolute(dir) && existsSync(join(dir, exe))) return join(dir, exe)
  }
  throw Error('未找到客户端')
}
type Options = { signal?: AbortSignal; start?: (pid: number) => void; input?: string; rpc?: boolean }
async function call(exe: string, args: string[], cwd: string, o: Options = {}): Promise<string> {
  o.signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const proc = spawn(exe, args, {
      cwd,
      env: cleanEnv(),
      stdio: 'pipe',
      windowsHide: true,
      detached: process.platform !== 'win32'
    })
    let output = '',
      failed = false,
      trust = false
    const stop = () => {
      failed = true
      try {
        if (proc.pid && process.platform !== 'win32') process.kill(-proc.pid, 'SIGKILL')
        else proc.kill()
      } catch {}
    }
    const timer = setTimeout(stop, o.start ? 160000 : 25000)
    o.signal?.addEventListener('abort', stop, { once: true })
    proc.stdin.on('error', () => {})
    proc.stderr.on('data', (d) => {
      if (/untrusted workspace/i.test(String(d))) trust = true
    })
    proc.on('error', () => {
      failed = true
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', stop)
      if (!failed && code === 0) resolve(output)
      else reject(Error(trust ? '请先在 ~/.opengod-devin 中确认 Devin 信任' : '客户端未正常完成'))
    })
    if (o.rpc) {
      const send = (data: unknown) => proc.stdin.write(JSON.stringify(data) + '\n')
      createInterface({ input: proc.stdout }).on('line', (line) => {
        try {
          const m = JSON.parse(line)
          if (m.id === 1 && m.result) {
            send({ method: 'initialized', params: {} })
            send({ method: 'account/rateLimits/read', id: 2 })
          }
          if (m.id === 2) {
            output = JSON.stringify(m.result?.rateLimits ?? null)
            proc.stdin.end()
          }
        } catch {}
      })
      send({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'opengod_usage', version: '1.0.0' } }
      })
    } else {
      proc.stdout.setEncoding('utf8').on('data', (s) => {
        output += s
        if (output.length > 2000000) stop()
      })
      if (proc.pid) o.start?.(proc.pid)
      proc.stdin.end(o.input ?? '')
    }
  })
}
const fraction = z.number().min(0).max(1)
export function availability(provider: Provider, raw: unknown): Availability {
  const at = Date.now()
  if (provider === 'devin') {
    const v = z
      .object({
        families: z.array(
          z.object({
            variants: z.array(z.object({ model_uid: z.string(), cost_tier: z.string().optional() }))
          })
        )
      })
      .parse(raw)
    const free = v.families.some((f) =>
      f.variants.some((x) => x.model_uid === model && x.cost_tier === 'Free')
    )
    return {
      ready: free,
      at,
      detail: free ? 'SWE-2.1 Medium 免费' : '未确认免费模型',
      model: free ? model : undefined
    }
  }
  if (provider === 'gemini') {
    const g = z
      .object({
        command: z.object({
          data: z.object({
            groups: z.array(z.object({ name: z.string(), buckets: z.array(z.unknown()) }))
          })
        })
      })
      .parse(raw)
    const buckets = g.command.data.groups.find((x) => x.name === 'Gemini Models')?.buckets
    const list = z.array(z.object({ id: z.string(), remaining_fraction: fraction })).parse(buckets)
    const left = (id: string) =>
      Math.floor(fraction.parse(list.find((x) => x.id === id)?.remaining_fraction) * 100)
    const week = left('gemini-weekly'),
      hours = left('gemini-5h'),
      remaining = Math.min(week, hours)
    return {
      ready: remaining >= 3,
      at,
      remaining,
      model: gemini,
      detail: '5 小时剩 ' + hours + '% · 周剩 ' + week + '%'
    }
  }
  const window = z.object({
    usedPercent: z.number().min(0).max(100),
    windowDurationMins: z.number().nullish()
  })
  const r = z
    .object({
      primary: window,
      secondary: window.nullish(),
      credits: z.object({ hasCredits: z.boolean(), unlimited: z.boolean() }).nullish(),
      planType: z.string()
    })
    .parse(raw)
  const windows = r.secondary ? [r.primary, r.secondary] : [r.primary],
    remaining = Math.floor(100 - Math.max(...windows.map((w) => w.usedPercent)))
  const safe = r.credits?.hasCredits === false && r.credits?.unlimited === false && remaining >= 3
  return {
    ready: safe,
    at,
    remaining,
    detail:
      windows
        .map(
          (w) =>
            (w.windowDurationMins === 10080
              ? '周'
              : w.windowDurationMins === 300
                ? '5 小时'
                : '当前窗口') +
            '剩 ' +
            Math.floor(100 - w.usedPercent) +
            '%'
        )
        .join(' · ') + (safe ? '' : remaining < 3 ? ' · 余量低' : ' · 无法排除付费点数')
  }
}
export async function inspect(provider: Provider, cwd: string): Promise<Availability> {
  try {
    const raw =
      provider === 'codex'
        ? await call(command(), ['app-server'], cwd, { rpc: true })
        : provider === 'gemini'
          ? await call(cli('agy'), ['usage', '--json'], cwd)
          : await call(cli('devin'), ['models', 'list', '--format', 'json'], cwd)
    return availability(provider, JSON.parse(raw))
  } catch {
    return { ready: false, at: Date.now(), detail: '未能核实额度或登录状态' }
  }
}
export async function executeText(
  provider: 'devin' | 'gemini',
  i: Item,
  dir: string,
  signal: AbortSignal,
  start: (pid: number) => void,
  record: (usage?: Meter) => void
) {
  const schema = responseFor(i)
  const instruction =
    prompt(i) +
    '\n只输出一个 JSON 对象，必须符合以下 JSON Schema，禁止代码围栏或额外说明。\n' +
    JSON.stringify(z.toJSONSchema(schema))
  let raw: string
  if (provider === 'devin') {
    const cwd = devinRoot()
    mkdirSync(cwd, { recursive: true, mode: 0o700 })
    if (!lstatSync(cwd).isDirectory() || readdirSync(cwd).length) throw Error('Devin 专用目录必须为空')
    const path = join(dir, 'input.txt')
    writeFileSync(path, instruction, { mode: 0o600, flag: 'wx' })
    try {
      raw = await call(
        cli('devin'),
        [
          '-p',
          '--prompt-file',
          path,
          '--model',
          model,
          '--permission-mode',
          'normal',
          '--process-model',
          'in-process',
          '--respect-workspace-trust',
          'true',
          '--sandbox'
        ],
        cwd,
        { start, signal }
      )
    } finally {
      unlinkSync(path)
    }
  } else {
    const settings = {
      useG1Credits: false,
      permissions: {
        deny: [
          'command(*)',
          'read_file(*)',
          'write_file(*)',
          'mcp(*)',
          'read_url(*)',
          'execute_url(*)',
          'download_url(*)'
        ]
      }
    }
    const data = await call(
      cli('agy'),
      [
        '--print=',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--no-server',
        '--disable-slash-commands',
        '--model',
        gemini,
        '--settings',
        JSON.stringify(settings)
      ],
      dir,
      {
        start,
        signal,
        input: JSON.stringify({ event: 'user', message: { content: instruction } }) + '\n'
      }
    )
    const last = JSON.parse(data.trim().split('\n').at(-1)!)
    if (last.event !== 'result' || last.result?.status !== 'SUCCESS') throw Error('Gemini 返回异常')
    record(usageOf('gemini', last.result))
    raw = last.result.response
  }
  try {
    const parsed=JSON.parse(
        raw
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
      )
    if(i.thread?.mode==='talk' && typeof parsed?.content==='string')return parsed
    return schema.parse(parsed)
  } catch {
    throw Error('返回格式不符合约定')
  }
}

// Mac Devin exposes /usage only inside its terminal. Explicit refresh only.
// No trust confirmation, prompt text, shell, or saved terminal transcript.
const usageCommand = String.raw`log_user 0
set timeout 13
set env(TERM) xterm-256color
set stty_init "rows 50 columns 160"
spawn -noecho [lindex $argv 0] --process-model in-process --model [lindex $argv 1] --respect-workspace-trust true
exec /bin/stty rows 50 cols 160 < $spawn_out(slave,name)
match_max 65536
expect {
  -exact "\033\[6n" {send -- "\033\[1;1R"; exp_continue -continue_timer}
  -nocase -re {trust the authors|sign in|permission required|log in to} {exit 2}
  -exact "remaining" {}
  default {exit 3}
}
send -- "/usage"
set timeout 3
expect {
  -nocase -re {trust the authors|sign in|permission required|log in to} {exit 2}
  -exact "usage" {}
  default {exit 4}
}
after 350
send -- "\r"
set timeout 6
expect {
  -re {Daily.*Weekly.*used} {puts $expect_out(0,string)}
  default {exit 5}
}
send -- "\003"
after 200
close
`
export function devinBalance(stdout: string) {
  const plain = stdout.replace(/\x1b\[[0-9;:?<>]*[A-Za-z~]|[\x00-\x1f]/g, ' ').replace(/ +/g, ' ')
  const used = (label: string) => {
    const match = plain.match(new RegExp(label + ' [^0-9%]{0,65}([0-9]{1,3}(?:[.][0-9]+)?)% used', 'i'))
    return match && Number(match[1]) <= 100 ? Number(match[1]) : undefined
  }
  const daily = used('Daily'),
    weekly = used('Weekly')
  if (daily === undefined || weekly === undefined) return
  return { daily, weekly }
}
export async function readDevinBalance() {
  try {
    const cwd = devinRoot()
    if (process.platform !== 'darwin' || !lstatSync(cwd).isDirectory() || readdirSync(cwd).length) return
    const result = await call('/usr/bin/expect', ['-N', '-n', '-f', '-', cli('devin'), model], cwd, {
      input: usageCommand
    })
    return devinBalance(result)
  } catch {
    return undefined
  }
}
