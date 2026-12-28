import {cloneAsync,inspectVersion,removeTree,snapshotDigest} from './project-io.ts'
import type { Team } from './team.ts'
import { usageOf, type Meter } from './meter.ts'
import { createInterface } from 'node:readline'
import { projectPrompt } from './project-run.ts'
import { stepResponse } from './project-types.ts'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { z } from 'zod'
import { prompt, responseFor, type Item } from './domain.ts'

// Only use CLI diagnostic events. Do not store model text or tool output as an error.
export function providerLimit(text: string) {
  if (
    /usage[_ ]limit|insufficient_quota|quota exceeded|exceeded your current quota|credit balance|out of credits/i.test(
      text
    )
  )
    return 'Codex 额度不足'
  if (/rate[ _-]?limit|too many requests|(?:status(?: code)?|http)[: =]+429\b/i.test(text))
    return 'Codex 请求限流'
  return undefined
}

export function eventLimit(line: string) {
  if (line.length > 65536) return
  try {
    const event = JSON.parse(line)
    if (event?.type !== 'error' && event?.type !== 'turn.failed') return
    return providerLimit(JSON.stringify([event.message, event.error, event.code]))
  } catch {
    return undefined
  }
}

export interface Agent {
  run(i: Item, signal: AbortSignal, started: (pid: number, provider?: string) => void): Promise<unknown>
  recover?(id: string): unknown
}
// Avoid passing model arguments through cmd.exe or looking in the job's working directory.
export function windowsCodex(path: string, exists = existsSync) {
  for (const dir of path.split(';').map((p) => p.replace(/^"|"$/g, ''))) {
    if (!win32.isAbsolute(dir)) continue
    const exe = win32.join(dir, 'codex.exe')
    if (exists(exe)) return exe
    const scope = win32.join(dir, 'node_modules', '@openai')
    for (const root of [
      win32.join(scope, 'codex', 'node_modules', '@openai', 'codex-win32-x64'),
      win32.join(scope, 'codex-win32-x64'),
      win32.join(scope, 'codex')
    ]) {
      for (const bin of ['bin', 'codex']) {
        const program = win32.join(root, 'vendor', 'x86_64-pc-windows-msvc', bin, 'codex.exe')
        if (exists(program)) return program
      }
    }
  }
  throw Error('请安装 Windows x64 Codex CLI')
}
export const command = () =>
  process.platform === 'win32' ? windowsCodex(process.env.PATH ?? '') : 'codex'
export function cleanEnv() {
  const env: NodeJS.ProcessEnv = {}
  for (const key of [
    'PATH',
    'HOME',
    'USER',
    ...(process.platform === 'win32'
      ? ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'TEMP', 'TMP', 'PATHEXT']
      : []),
    'TMPDIR',
    'LANG',
    'CODEX_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'https_proxy',
    'http_proxy',
    'no_proxy'
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (process.platform === 'darwin' && !env.HTTPS_PROXY && !env.https_proxy) {
    try {
      const settings = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 2000 })
      const port = settings.match(/HTTPSPort : (\d+)/)?.[1]
      if (port && /HTTPSEnable : 1/.test(settings) && /HTTPSProxy : 127\.0\.0\.1\s/.test(settings)) {
        env.HTTPS_PROXY = env.HTTP_PROXY = 'http://127.0.0.1:' + port
      }
    } catch {
      /* respect an absent proxy */
    }
  }
  return env
}

export function probe() {
  try {
    const opts = { encoding: 'utf8' as const, env: cleanEnv(), timeout: 5000, stdio: 'pipe' as const }
    const program = command()
    const version = execFileSync(program, ['--version'], opts).trim()
    const help = execFileSync(program, ['exec', '--help'], opts)
    const login = execFileSync(program, ['login', 'status'], {
      ...opts,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    void login
    if (
      ![
        '--ephemeral',
        '--output-schema',
        '--ignore-user-config',
        '--output-last-message',
        '--sandbox'
      ].every((k) => help.includes(k))
    )
      throw Error()
    return { ok: true, version }
  } catch {
    return { ok: false, version: '请检查 Codex CLI 和登录状态' }
  }
}

// Spend extra reasoning only on a work step with repeated negative evidence.
export function effortFor(item: Pick<Item, 'project' | 'stage' | 'repairs'>) {
  return item.project?.config.continuous && item.stage === 'work' && item.repairs >= 3 ? 'high' : 'low'
}

export class Codex implements Agent {
  team?: Team
  root: string
  constructor(root: string) {
    this.root = root
  }
  recover(id: string) {
    const target = join(this.root, id, 'result.json')
    if (statSync(target).size > 160000) throw Error('结果太大')
    return JSON.parse(readFileSync(target, 'utf8'))
  }
  async run(i: Item, signal: AbortSignal, started: (pid: number, provider?: string) => void) {
    const schema = z.toJSONSchema(i.project && i.stage === 'work' ? stepResponse : responseFor(i))
    const run = async (begin: (pid: number) => void) => {
      const source=i.thread?.inspection
      const runModel=()=>this.invoke(i.attempt!,!!i.project||!!source,!source&&i.stage==='work',schema,
        i.project?projectPrompt(i):prompt(i),effortFor(i),signal,begin,(!!i.order?.query||!!i.thread?.lookup)&&!i.segments&&!i.evidencePage&&!source&&!i.project,!!i.order?.query)
      if(!source)return runModel()
      if(i.origin!=='手动交代'||!i.thread?.investigation||i.project)throw Error('无效的检查范围')
      const work=join(this.root,i.attempt!,'work')
      try{
        const version=await inspectVersion(source.root,join(this.root,'..'))
        if(version.identity!==source.identity||version.digest!==source.digest||version.branch!==source.branch)
          throw Error('项目已变化，请重新选择')
        signal.throwIfAborted()
        await cloneAsync(source.root,work)
        if((await snapshotDigest(work)).digest!==source.digest)
          throw Error('副本与授权版本不符')
        signal.throwIfAborted()
        if(this.team&&!this.team.enabled('codex'))throw Error('Codex 已关闭')
        return await runModel()
      }finally{await removeTree(work)}
    }
    return this.team ? this.team.run(i, signal, started, run) : run(started)
  }
  async discover(id: string, schema: z.ZodType, instruction: string, signal: AbortSignal) {
    if (this.team && !this.team.enabled('codex')) throw Error('Codex 已关闭')
    if (this.team?.automatic && !(await this.team.check('codex')).ready)
      throw Error('暂无可核实的订阅或免费额度')
    if (this.team && !this.team.enabled('codex')) throw Error('Codex 已关闭')
    return this.invoke(id, true, false, z.toJSONSchema(schema), instruction, 'medium', signal, () => {})
  }
  private async invoke(
    id: string,
    project: boolean,
    writable: boolean,
    schema: unknown,
    instruction: string,
    effort: string,
    signal: AbortSignal,
    started: (pid: number, provider?: string) => void,
    liveSearch=false,
    requireLookup=false
  ) {
    const dir = join(this.root, id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const cwd = project ? join(dir, 'work') : dir
    const permissions = project
      ? [
          '-c',
          'default_permissions="opengod"',
          '-c',
          'permissions.opengod.network.enabled=false',
          '-c',
          'permissions.opengod.filesystem={":minimal"="read","/usr"="read","/System"="read","/opt/homebrew"="read","/Library/Developer"="read","/private/tmp"="deny",' +
            JSON.stringify(cwd) +
            '="' +
            (writable ? 'write' : 'read') +
            '"}'
        ]
      : ['--sandbox', 'read-only']
    writeFileSync(join(dir, 'schema.json'), JSON.stringify(schema))
    const flags = [
      'exec',
      '--ephemeral',
      '--json',
      ...permissions,
      '--ignore-user-config',
      ...[
        'apps',
        'hooks',
        ...(project ? [] : ['shell_tool', 'unified_exec']),
        'multi_agent',
        'in_app_browser',
        'memories'
      ].flatMap((k) => ['--disable', k]),
      '--skip-git-repo-check',
      '-c',
      liveSearch ? 'web_search="live"' : 'web_search="disabled"',
      '-c',
      'model_reasoning_effort="' + effort + '"',
      '--output-schema',
      join(dir, 'schema.json'),
      '--output-last-message',
      join(dir, 'result.json'),
      '-'
    ]
    signal.throwIfAborted()
    let searched=false
    await new Promise<void>((resolve, reject) => {
      const child = spawn(command(), flags, {
        cwd,
        env: { ...cleanEnv(), NODE_DISABLE_COMPILE_CACHE: '1' },
        stdio: 'pipe',
        windowsHide: true,
        detached: process.platform !== 'win32'
      })
      let tail = '',
        killed = false,
        force: NodeJS.Timeout | undefined
      const kill = (sig: NodeJS.Signals) => {
        try {
          if (process.platform === 'win32') child.kill(sig)
          else if (child.pid) process.kill(-child.pid, sig)
        } catch {}
      }
      const stop = () => {
        if (killed) return
        killed = true
        kill('SIGTERM')
        force = setTimeout(() => kill('SIGKILL'), 3000)
      }
      const timer = setTimeout(stop, project ? 600_000 : 180_000)
      signal.addEventListener('abort', stop, { once: true })
      let limit: string | undefined
      let record: ((m?: Meter) => void) | undefined
      createInterface({ input: child.stdout }).on('line', (line) => {
        limit = eventLimit(line) ?? limit
        if(requireLookup&&line.includes('web_search')&&line.length<=65536){
          try{
            const event=JSON.parse(line)
            if(event.type==='item.completed'&&['web_search','web_search_call'].includes(event.item?.type)&&event.item?.status!=='failed')searched=true
          }catch{}
        }
        if (record && line.length <= 65536 && line.includes('turn.completed')) {
          try {
            record(usageOf('codex', JSON.parse(line)))
          } catch {}
        }
      })
      child.stderr.on('data', (chunk) => {
        tail = (tail + chunk).slice(-4096)
      })
      child.stdin.on('error', () => {})
      child.on('error', () => reject(Error('Codex 启动失败，请检查安装路径')))
      child.on('close', (code) => {
        clearTimeout(timer)
        clearTimeout(force)
        signal.removeEventListener('abort', stop)
        if (code === 0 && !killed) resolve()
        else
          reject(
            Error(
              killed
                ? '执行中断或超时'
                : (limit ??
                    providerLimit(tail) ??
                    (/timed out|connect/i.test(tail)
                      ? 'Codex 连接超时'
                      : `Codex 退出 (${code})，请检查登录和版本`))
            )
          )
      })
      if (child.pid) {
        started(child.pid)
        record = this.team?.begin(id, 'codex')
      }
      child.stdin.end(instruction)
    })
    if(requireLookup&&!searched)throw Error('没有可核实的公开检索记录')
    try {
      return this.recover(id)
    } catch {
      throw Error('未收到完整的结构化结果')
    }
  }
}
