import { ProjectError } from './project-types.ts'

const host = 'tests/project.test.ts'
const network = 'tests/loopback.test.ts'
export const directUnit = (path: string) => /^tests\/[^/]*\.test\.ts$/.test(path) && path !== host && path !== network
export const safeUnit = (path: string) => /^tests\/[-\w.@=+,]+\.test\.ts$/.test(path)

const markers = [
  'server/project-files.ts',
  'server/project-test.ts',
  'server/engine.ts',
  'server/codex.ts'
]

export function isOpenGod(pkg: string, files: ReadonlySet<string>) {
  return markers.every((f) => files.has(f)) && !!pkg && JSON.parse(pkg)?.name === 'opengod'
}

function isTestStep(part: string) {
  const command = part.replace(/^(?:\w+=\S+\s+)*(?:(?:npx|pnpm exec|npm exec --|yarn)\s+)?/, '')
  return (
    /^(?:node\s+--test|jest|vitest|mocha|ava|tap|jasmine|pytest|cypress\s+run)(?:\s|$)/.test(command) ||
    /^(?:(?:go|cargo|make|playwright|bun|deno)\s+test|python3?\s+-m\s+(?:pytest|unittest))(?:\s|$)/.test(command) ||
    /^(?:npm|pnpm|yarn)\s+(?:run\s+)?test(?:[:_-][\w-]+)*(?:\s|$)/.test(part)
  )
}

// Discover only from trusted snapshot paths. Never expand a glob in the candidate.
export function discoverTests(pkg: string, files: ReadonlySet<string>) {
  let scripts: Record<string, unknown>
  try {
    scripts = pkg ? JSON.parse(pkg)?.scripts || {} : {}
  } catch {
    throw new ProjectError('无法解析 package.json')
  }
  const commands: string[] = []
  const excluded: string[] = []
  const paths = [...files]
  const self = isOpenGod(pkg, files)
  let reason = ''
  if (self) {
    const units = paths.filter(directUnit).sort()
    if (files.has(host))
      excluded.push(host + ' 需要在宿主机创建项目并再次启动 macOS 沙箱，隔离副本不支持嵌套执行。')
    if (files.has(network))
      excluded.push(network + ' 需要监听本机回环端口，隔离副本禁用网络，在宿主机 npm test 中运行。')
    const unsafe = units.find((f) => !safeUnit(f))
    if (!units.length) reason = '没有可在隔离副本运行的 OpenGod 单元测试。'
    else if (unsafe) reason = '测试路径不符合命令白名单，无法自动覆盖 ' + unsafe
    else commands.push('node --test ' + units.join(' '))
  }
  const mgr = files.has('pnpm-lock.yaml') ? 'pnpm' : files.has('yarn.lock') ? 'yarn' : 'npm'
  const priority = (name: string) =>
    name === 'test' ? 0 : /^test[:_-]unit$/.test(name) ? 1 : /browser|e2e|integration/.test(name) ? 3 : 2
  const nodeTests = paths.some((f) =>
    /(?:^|\/)(?:test\/.*|test|test-.+|.+[._-]test(?:-.+)?)\.[cm]?[jt]s$/.test(f)
  )
  const integration: string[] = []
  for (const name of Object.keys(scripts)
    .filter((n) => /^test(?:[:_-][\w-]+)*$/.test(n))
    .sort((a, b) => priority(a) - priority(b))) {
    const script = scripts[name]
    if (typeof script !== 'string' || /no test specified/i.test(script)) continue
    const parts = script.split(/&&|;|\n/).map((part) => part.trim()).filter(Boolean)
    if (!parts.length) continue
    if (parts.length > 1) {
      // An unknown build step alone cannot establish that the script runs tests.
      if (!parts.some(isTestStep)) continue
    } else if (
      /^(?:echo|true|exit|tsc|eslint|webpack|vite build|(?:npm|pnpm|yarn) (?:run )?(?:build|check|typecheck|lint))\b/i.test(
        parts[0]
      )
    )
      continue
    if (script.trim() === 'node --test' && !nodeTests) continue
    const target = priority(name) === 3 ? integration : commands
    target.push(name === 'test' ? mgr + ' test' : mgr + ' run ' + name)
  }
  if (!self && nodeTests) commands.push('node --test')
  if (paths.some((f) => /(?:^|\/)(?:test[^/]*|[^/]+_test)\.py$/.test(f))) {
    const unit =
      'python3 -m unittest discover -s ' + (paths.some((f) => f.startsWith('tests/')) ? 'tests' : '.')
    const pytest = 'python3 -m pytest'
    commands.push(
      ...(files.has('pytest.ini') ||
      paths.some((f) => f.endsWith('conftest.py') || f.endsWith('_test.py'))
        ? [pytest, unit]
        : [unit, pytest])
    )
  }
  if (files.has('go.mod')) commands.push('go test ./...')
  if (files.has('Cargo.toml')) commands.push('cargo test --offline')
  if (files.has('Makefile')) commands.push('make test')
  commands.push(...integration)
  return { commands, excluded, reason, defaultCommand: reason ? '' : commands[0] || '' }
}
