import { cloneAsync, prepareDeps, removeTree } from './project-io.ts'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { mkdirSync, realpathSync, writeFileSync, existsSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { validateCommand } from './project-files.ts'
import type { TestEvidence } from './project-types.ts'

// Local test scripts are project code. Give them a throw-away tree, no login
// environment, and no network or write access to the source or scheduler.
const profile = `(version 1)
(deny default)
(import "system.sb")
(allow file-map-executable)
(allow process-exec process-fork sysctl-read mach-lookup file-read-metadata)
(allow file-read* (subpath "/dev") (subpath "/usr") (subpath "/bin") (subpath "/private/etc") (subpath "/Library/Developer") (subpath "/System") (subpath "/opt/homebrew") (subpath "/private/var/db/timezone"))
(allow file-read* file-write* (subpath (param "WORK")) (literal "/dev/null"))`

export function cleanOutput(s: string) {
  return stripVTControlCharacters(s)
    .replace(/(bearer\s+|(?:token|password|secret|api[_-]?key)\s*[=:]\s*)\S+/gi, '$1[已隐藏]')
    .replace(/\b(?:sk-|ghp_)[\w-]{12,}/g, '[已隐藏]')
    .slice(-5000)
}

export function classifyTest(command: string, code: number | null, output: string, interruption = '') {
  const result = (classification: NonNullable<TestEvidence['classification']>, reason: string) => ({
    command,
    classification,
    reason,
    ok: classification === 'passed'
  })
  if (interruption) return result('unknown', interruption)
  // Successful node:test titles can describe failures or include literal error names.
  output = output.replace(/^[ \t]*✔ [^\r\n]+ \([\d.]+ms\)[ \t]*$/gm, '')
  const failed =
    /^[ \t]*(?:not ok\b|ERROR(?: at | collecting |: | +\S+::)|✖ |FAILED(?:\s|$)|FAIL\s+\S|--- FAIL:)|\bfail [1-9]\d*\b|\b[1-9]\d* (?:failed|failing|errors?|failures?)\b|\b(?:errors?|failures?|failed):\s*[1-9]\d*\b|test result: FAILED/im
  const empty =
    /\btests 0\b|no tests? (?:found|ran|collected)|Ran 0 tests?|\b0 passing\b|no test files found|collected 0 items/i
  if (/^(?:(?:npm|pnpm|bun|yarn) (?:run )?|make )(?:build|check|typecheck|lint)\b/.test(command))
    return result('unknown', '构建或静态检查不能代替测试')
  const assertion = /AssertionError|ERR_ASSERTION|assertion failed|^E +assert |^FAIL: /im.test(output)
  if (
    /不能选择系统、用户或服务数据目录|^\s*(?:sandbox-exec:|sandbox_apply|sandbox_init|Error: (?:EPERM|EACCES):|PermissionError: \[Errno)/im.test(
      output
    )
  )
    return result('environment', '沙箱或文件权限拒绝执行')
  // Expected and actual values in assertion diagnostics may contain OS error names.
  if (assertion) return result('code', '测试断言失败')
  if (/^[ \t]*(?:operation not permitted|permission denied)[ \t]*$/im.test(output))
    return result('environment', '沙箱或文件权限拒绝执行')
  if (
    /command not found|(?:^|: )[\w./-]+: not found|spawn \S+ ENOENT|No module named pytest|Cannot find package|executable file not found|ENOTCACHED|Missing script:/im.test(
      output
    )
  )
    return result('environment', '缺少本地测试工具、脚本或离线依赖')
  if (code !== 0 || failed.test(output) || assertion) {
    if (
      /sandbox-exec:|sandbox_apply|sandbox_init|\b(?:EPERM|EACCES)\b|operation not permitted|permission denied/i.test(
        output
      )
    )
      return result('environment', '沙箱或文件权限拒绝执行')
    if (/SyntaxError|ReferenceError|TypeError|Cannot find module ['"]\./im.test(output))
      return result('code', '测试断言或源码执行报错')
    if (/ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError/i.test(output))
      return result('unknown', '模块无法加载，需核实依赖与源码引用')
    if (failed.test(output)) return result('code', '测试框架报告用例失败')
    if (empty.test(output)) return result('unknown', '没有运行测试')
    return result('unknown', '执行异常，缺少可定位的失败依据')
  }
  if (empty.test(output) || /\bpass 0\b/i.test(output)) return result('unknown', '没有运行通过的测试')
  // unittest counts skips and expected failures in "Ran". Require its final verdict.
  if (/^Ran \d+ tests?\b/m.test(output)) {
    const summary = /^Ran (\d+) tests?(?: in [\d.]+s)?\s+OK(?: \(([^\r\n]*)\))?\s*$/m.exec(output)
    if (!summary) return result('unknown', '缺少 unittest 成功汇总')
    let passed = Number(summary[1])
    for (const field of summary[2]?.split(', ') ?? []) {
      const count = /^(?:skipped|expected failures)=(\d+)$/.exec(field)
      if (!count) return result('unknown', '无法确认 unittest 通过数量')
      passed -= Number(count[1])
    }
    if (passed <= 0) return result('unknown', '没有运行通过的测试')
    return result('passed', '退出码为 0 且 unittest 汇总有通过用例')
  }
  if (
    !/^[ \t]*(?:[#ℹ][ \t]*)?pass [1-9]\d*[ \t]*$|\b[1-9]\d* (?:passed|passing|tests? passed)|^ok (?:\d+\b|\s*\S+\s+\d+\.\d+s)|Passed:\s+[1-9]/im.test(
      output
        .replace(/^.*#[ \t]*(?:skip|todo)\b.*$/gim, '')
        .replace(/^ok\s+\S+[ \t]+[\d.]+s[ \t]+\[no (?:tests to run|test files)\].*$/gim, '')
    )
  )
    return result('unknown', '退出成功，但未发现实际用例通过的证据')
  return result('passed', '退出码为 0 且有用例通过记录')
}

export function blocksTest(run: TestEvidence) {
  if (run.ok) return false
  const kind = run.classification ?? classifyTest(run.command ?? '', run.code, run.output).classification
  return kind !== 'code'
}

// Inspect complete output before shortening the display log. Fail closed on excessive output.
export function testTranscript() {
  const limit = 4 * 1024 * 1024
  let transcript = ''
  let overflow = false
  return {
    collect(part: string) {
      const remaining = limit - transcript.length
      if (part.length > remaining) overflow = true
      transcript += part.slice(0, remaining)
    },
    finish(command: string, code: number | null, interruption = '') {
      const log = stripVTControlCharacters(transcript)
      const verdict = classifyTest(command, code, log, interruption)
      if (overflow && !interruption && (verdict.ok || verdict.classification === 'unknown'))
        return { ...classifyTest(command, code, '', '测试输出超限，无法完整核验'), log }
      return { ...verdict, log }
    }
  }
}

export async function runTest(
  snapshot: string,
  root: string,
  deps: string,
  command: string,
  signal: AbortSignal,
  started: (pid: number) => void,
  timeout = 360000,
  witness?: string
): Promise<TestEvidence> {
  const args = validateCommand(command)
  const start = Date.now()
  const cwd = join(root, 'src'),
    home = join(root, 'home')
  try {
    await cloneAsync(snapshot, cwd)
    // The discovery probe only exists in this disposable, sandboxed test tree.
    let witnessCount = 0
    if (witness) {
      const batch: unknown = witness.startsWith('[') ? JSON.parse(witness) : [witness]
      if (
        !Array.isArray(batch) ||
        !batch.length ||
        batch.length > 3 ||
        !batch.every((code) => typeof code === 'string' && code.length <= 6000)
      )
        throw Error('反例格式错误')
      witnessCount = batch.length
      const names = batch.map((code, n) => {
        const file = n ? 'opengod-witness-' + n + '.test.mjs' : 'opengod-witness.test.mjs'
        writeFileSync(join(cwd, file), code, { flag: 'wx' })
        return file
      })
      args.splice(
        0,
        args.length,
        'node',
        ...(existsSync(join(deps, 'node_modules/tsx/package.json')) ? ['--import', 'tsx'] : []),
        '--test',
        ...names
      )
    }
    await prepareDeps(deps, cwd)
    mkdirSync(home, { recursive: true })
    signal.throwIfAborted()
    return await new Promise<TestEvidence>((resolve, reject) => {
      const proc = spawn(
        '/usr/bin/sandbox-exec',
        ['-D', 'WORK=' + realpathSync(root), '-p', profile, ...args],
        {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
          env: {
            PATH: [
              dirname(process.execPath),
              '/usr/local/bin',
              '/opt/homebrew/bin',
              '/usr/bin',
              '/bin',
              '/usr/sbin'
            ].join(':'),
            HOME: home,
            TMPDIR: home,
            TMP: home,
            TEMP: home,
            CI: '1',
            LANG: 'en_US.UTF-8',
            NO_COLOR: '1',
            NODE_DISABLE_COMPILE_CACHE: '1',
            npm_config_offline: 'true',
            npm_config_update_notifier: 'false',
            npm_config_audit: 'false',
            npm_config_fund: 'false'
          }
        }
      )
      const transcript = testTranscript()
      let expired = false
      const stop = () => {
        try {
          if (proc.pid) process.kill(-proc.pid, 'SIGKILL')
        } catch {}
      }
      signal.addEventListener('abort', stop, { once: true })
      const timer = setTimeout(() => {
        expired = true
        stop()
      }, timeout)
      proc.stdout.setEncoding('utf8').on('data', transcript.collect)
      proc.stderr.setEncoding('utf8').on('data', transcript.collect)
      proc.on('error', reject)
      proc.on('close', (code) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        const interruption = expired ? '执行超时' : signal.aborted ? '执行已取消' : ''
        const { log, ...verdict } = transcript.finish(command, code, interruption)
        if (
          witnessCount &&
          verdict.ok &&
          !new RegExp('^[ℹ#]\\s+pass ' + witnessCount + '\\s*$', 'm').test(log)
        ) {
          Object.assign(verdict, {
            ok: false,
            classification: 'unknown',
            reason: '未能证实所有独立反例通过'
          })
        }
        resolve({
          ...verdict,
          code,
          elapsed: Date.now() - start,
          output:
            (interruption || '退出码 ' + code) + '\n' + cleanOutput(log).replaceAll(root, '<测试目录>')
        })
      })
      if (proc.pid) started(proc.pid)
    })
  } catch (error) {
    signal.throwIfAborted()
    return {
      command,
      ok: false,
      code: null,
      elapsed: Date.now() - start,
      classification: 'environment',
      reason: '隔离测试准备或启动失败',
      output: cleanOutput(String(error)).replaceAll(root, '<测试目录>')
    }
  } finally {
    await removeTree(root)
  }
}
