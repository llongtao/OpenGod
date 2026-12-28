import { directUnit, discoverTests, isOpenGod, safeUnit } from './acceptance.ts'
import ignore from 'ignore'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, isAbsolute, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import {
  constants as fs,
  copyFileSync,
  openSync,
  readSync,
  closeSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  lstatSync,
  renameSync,
  linkSync,
  unlinkSync,
  chmodSync,
  symlinkSync,
  readlinkSync
} from 'node:fs'
import { createTwoFilesPatch } from 'diff'
import { hash } from './domain.ts'
import {
  ProjectError,
  type Selection,
  type Project,
  type ProjectInfo,
  type Changes
} from './project-types.ts'

const skip = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'coverage',
  'target',
  'build',
  '__pycache__',
  'venv',
  'node-compile-cache',
  'out',
  'vendor-cache',
  'DerivedData'
])
const privateFile =
  /^(?:\.env.*|.*\.(?:pem|pfx|p12|key|keystore|sqlite\d*|db|log)|id_(?:rsa|ed25519)|credentials.*|secrets?.*|.*auth\.json|.*service.account.*\.json|.*\.local\..*)$/i
const allowedDot = new Set([
  '.gitignore',
  '.editorconfig',
  '.prettierrc',
  '.eslintrc',
  '.eslintrc.json',
  '.nvmrc',
  '.prettierignore'
])
export const inside = (root: string, path: string) => root === path || path.startsWith(root + sep)
const ignored = (name: string) =>
  skip.has(name) || privateFile.test(name) || (name.startsWith('.') && !allowedDot.has(name))
const protectedName =
  /(^|\/)(?:tests?|__tests__|spec|fixtures|package\.json|.*lock\.(?:json|yaml)|yarn\.lock|pyproject\.toml|.*\.config\.[^/]+|tsconfig[^/]*\.json|Makefile|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|AGENTS\.md)(?:\/|$)|(?:\.test\.|\.spec\.|_test\.|\/test_|^test_)/i
function fail(reason: string): never {
  throw new ProjectError(reason)
}
// Hash large assets in bounded chunks. Copy-on-write snapshots retain assets required by tests.
const chunk = Buffer.allocUnsafe(1024 * 1024)
function sha(file: string) {
  const fd = openSync(file, fs.O_RDONLY | fs.O_NOFOLLOW)
  try {
    const h = createHash('sha256')
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null)
      if (!n) return h.digest('hex')
      h.update(chunk.subarray(0, n))
    }
  } finally {
    closeSync(fd)
  }
}
function dir(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
}
function file(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile()
}
function readMetadata(path: string) {
  return file(path) && lstatSync(path).size < 1000000 ? readFileSync(path, 'utf8') : ''
}

export function inspectProject(input: string, store: string): ProjectInfo {
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))
    fail('当前本地项目验收需要 macOS 的隔离执行环境')
  if (!isAbsolute(input) || /[\x00-\x1f]/.test(input)) fail('请填写本地项目的绝对路径')
  let root: string
  try {
    root = realpathSync(input)
  } catch {
    fail('找不到该目录，检查路径和读取权限')
  }
  if (
    !dir(root) ||
    root.split('/').length < 4 ||
    root === '/private/var/tmp' ||
    root === '/private/var/folders' ||
    inside(root, homedir()) ||
    inside(root, store) ||
    inside(store, root) ||
    /^\/(System|Library|bin|usr|etc|dev|opt|private\/etc)(\/|$)/.test(root) ||
    root.split('/').some((n) => /^\.(git|codex|opengod|ssh|aws|config)$/i.test(n))
  )
    fail('请选择具体的项目目录，不能选择系统、用户或服务数据目录')
  const pkg = readMetadata(join(root, 'package.json'))
  const inventory = { files: 0, bytes: 0 }
  const plan = discoverTests(pkg, new Set(manifest(root, false, false, inventory).keys()))
  const git = join(root, '.git')
  const head = dir(git) ? readMetadata(join(git, 'HEAD')).trim() : ''
  const branch =
    head.replace(/^ref: refs\/heads\//, '') ||
    (file(git) ? 'Git worktree' : dir(git) ? 'Git' : '本地目录')
  const stat = lstatSync(root)
  const identity = hash(JSON.stringify([root, stat.dev, stat.ino]))
  return {
    root,
    branch,
    identity,
    fingerprint: hash(JSON.stringify([identity, head, pkg, plan])),
    ...inventory,
    ...plan
  }
}

export function validateCommand(command: string) {
  const args = command.trim().split(/\s+/)
  const allowed =
    /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|lint|check|build|typecheck|verify|validate)(?:[._:-][\w-]+)*|node (?:--test|[\w.-]+(?:\/[\w.-]+)*\.[cm]?[jt]s)|python3 -m (?:unittest|pytest)|pytest|go test|cargo test|make (?:test|check)|deno test|swift test|dotnet test)(?: |$)/
  if (
    !allowed.test(args.join(' ')) ||
    args.some(
      (a) => !/^[-a-zA-Z0-9_./:@=+,]+$/.test(a) || a.startsWith('/') || a.split('/').includes('..')
    ) ||
    args.some((a) =>
      /^(?:publish|deploy|release|install|uninstall|push|add|exec|login|update|remove|ci)$/.test(a)
    )
  )
    fail('只接受本地测试命令和简单参数，不支持 shell 拼接、安装或发布')
  return args
}

type Manifest = Map<string, string>
function manifest(
  root: string,
  strict = false,
  signatures = true,
  inventory?: { files: number; bytes: number }
) {
  if (!dir(root)) fail('项目快照目录不可用')
  const out: Manifest = new Map()
  function walk(base: string, inherited: ((file: string) => boolean)[] = []) {
    const rules = readMetadata(join(root, base, '.gitignore'))
    const local = ignore().add(rules)
    const matchers = rules
      ? [...inherited, (file: string) => local.ignores(file.slice(base ? base.length + 1 : 0))]
      : inherited
    for (const entry of readdirSync(join(root, base), { withFileTypes: true })) {
      const name = entry.name,
        path = join(base, name),
        absolute = join(root, path)
      if (ignored(name) || matchers.some((matches) => matches(path + (entry.isDirectory() ? '/' : ''))))
        continue
      if (/[\x00-\x1f\\]/.test(name)) fail('不支持含控制字符或反斜杠的文件名')
      if (entry.isSymbolicLink()) {
        if (strict) fail('不允许新建符号链接 ' + path)
        continue
      }
      if (entry.isDirectory()) {
        if (file(join(absolute, '.git')) || dir(join(absolute, '.git'))) continue
        walk(path, matchers)
        continue
      }
      if (!entry.isFile()) {
        if (strict) fail('只允许普通文件')
        continue
      }
      const stat = lstatSync(absolute)
      if (!stat.isFile() || stat.nlink !== 1) {
        if (strict) fail('不允许硬链接')
        continue
      }
      if (inventory) {
        inventory.bytes += stat.size
        inventory.files++
      }
      out.set(path, signatures ? sha(absolute) : '')
    }
  }
  walk('')
  return out
}
export function projectDigest(root: string) {
  return digest(manifest(root))
}
function digest(m: Manifest) {
  return hash(JSON.stringify([...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
}
function copyFile(src: string, dst: string) {
  mkdirSync(dirname(dst), { recursive: true })
  try {
    copyFileSync(src, dst, fs.COPYFILE_EXCL | fs.COPYFILE_FICLONE)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') fail('磁盘空间不足，无法创建独立项目副本')
    throw e
  }
  chmodSync(dst, lstatSync(src).mode & 0o777)
}
function copySnapshot(source: string, target: string, files: Manifest) {
  mkdirSync(target, { recursive: true })
  for (const [name, signature] of files) {
    const src = join(source, name),
      dst = join(target, name)
    if (realpathSync(src) !== src || !file(src)) fail('项目文件路径已变化')
    copyFile(src, dst)
    if (sha(dst) !== signature) fail('复制期间项目发生变化，请重新开始')
  }
}
// Materialize a locked local package as ordinary files, never as an escaping link.
// Only an installed, declared direct dependency below a sibling directory is eligible.
function localPackages(source: string) {
  const packages = new Map<string, string>()
  try {
    const pkg = JSON.parse(readMetadata(join(source, 'package.json')))
    const lock = JSON.parse(readMetadata(join(source, 'package-lock.json'))).packages
    for (const [name, ref] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (
        typeof ref !== 'string' ||
        !/^file:\.\.\/[-\w]+(?:\/[-\w.]+)*$/.test(ref) ||
        !/^(?:@[-\w.]+\/)?[-\w.]+$/.test(name) ||
        name.split('/').some((n) => n.startsWith('.'))
      )
        continue
      const path = ref.slice(5)
      if (
        path
          .split('/')
          .slice(1)
          .some((n) => n.startsWith('.'))
      )
        continue
      const key = 'node_modules/' + name
      if (lock?.[key]?.link === true && lock[key].resolved === path && lock[path]?.name === name)
        packages.set(key, resolve(source, path))
    }
  } catch {
    /* Not an npm project with linked dependencies. */
  }
  return packages
}

function fileMetadataMatches(root: string, name: string) {
  try {
    return JSON.parse(readMetadata(join(root, 'package.json'))).name === name
  } catch {
    return false
  }
}
export function copyDeps(source: string, target: string) {
  const deps = join(source, 'node_modules')
  if (!dir(deps)) return
  const local = localPackages(source)
  function walk(path: string) {
    const src = join(source, path),
      dest = join(target, path)
    mkdirSync(dest, { recursive: true })
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const name = entry.name
      if (privateFile.test(name) || ['.git', '.cache', '.npmrc', '.codex', '.env'].includes(name))
        continue
      const file = join(src, name),
        copy = join(dest, name)
      if (entry.isDirectory()) walk(join(path, name))
      else if (entry.isFile()) copyFile(file, copy)
      else if (entry.isSymbolicLink()) {
        const link = readlinkSync(file)
        const pkg = local.get(join(path, name))
        if (
          pkg &&
          !isAbsolute(link) &&
          resolve(src, link) === pkg &&
          dir(pkg) &&
          realpathSync(pkg) === pkg &&
          realpathSync(file) === pkg &&
          fileMetadataMatches(pkg, join(path, name).slice('node_modules/'.length))
        ) {
          const files = manifest(pkg)
          for (const key of files.keys())
            if (!/^(?:package\.json|(?:src\/|lib\/)?[\w./-]+\.[cm]?[jt]sx?)$/.test(key))
              files.delete(key)
          copySnapshot(pkg, copy, files)
          continue
        }
        if (
          !isAbsolute(link) &&
          inside(deps, resolve(src, link)) &&
          existsSync(file) &&
          inside(deps, realpathSync(file))
        )
          symlinkSync(link, copy)
      }
    }
  }
  walk('node_modules')
}

export function startProject(
  store: string,
  id: string,
  config: Selection,
  preparedDeps?: string
): Project {
  const meta = inspectProject(config.root, store)
  if (meta.root !== config.root || meta.fingerprint !== config.fingerprint)
    fail('项目或配置已变动，请重新识别目录')
  if (config.automatic) config = { ...config, command: meta.defaultCommand }
  if (!config.command) fail(meta.reason || '未识别到可用测试，请指定测试命令')
  if (config.command.length > 400 && config.command !== meta.defaultCommand) fail('手动测试命令过长')
  validateCommand(config.command)
  const source = manifest(config.root)
  if (!source.size) fail('该项目没有可读取的源文件')
  const base = join(store, 'projects', id, 'base')
  copySnapshot(config.root, base, source)
  const plan = discoverTests(readMetadata(join(base, 'package.json')), new Set(source.keys()))
  if (plan.defaultCommand !== meta.defaultCommand || plan.reason !== meta.reason)
    fail('复制期间验收范围发生变化，请重新识别目录')
  // A patrol already froze dependencies before running the two baseline probes.
  // Move only that private copy. Source, branch, and digest are still rechecked.
  if (preparedDeps) {
    const frozen = join(preparedDeps, 'node_modules')
    if (dir(frozen)) renameSync(frozen, join(dirname(base), 'node_modules'))
  } else copyDeps(config.root, dirname(base))
  return {
    config: { ...config },
    excluded: config.command === plan.defaultCommand ? plan.excluded : [],
    branch: meta.branch,
    identity: meta.identity,
    baseDigest: digest(source),
    base,
    snapshot: base,
    completed: [],
    tests: [],
    history: [],
    repairing: false,
    ready: false,
    files: []
  }
}
export function clone(source: string, target: string) {
  copySnapshot(source, target, manifest(source, true))
}
export class ProtectionError extends ProjectError {}

const securityFiles = new Set([
  'server/continuation.ts',
  'server/project-files.ts',
  'server/project-test.ts',
  'server/project-io.ts',
  'server/concerns.ts',
  'server/care-host.ts',
  'server/sense-host.ts',
  'server/chat-read.ts',
  'server/chat-login.ts',
  'server/chat-host.ts',
  'server/chatlab.ts',
  'server/weflow.ts',
  'server/bundled-weflow.ts',
  'server/wechat-connect.ts',
  'scripts/mac/opengod.swift',
  'scripts/mac/signing.mjs',
  'scripts/mac/continuity.mjs',
  'scripts/mac/package.mjs',
  'scripts/package-runtime.mjs',
  'scripts/wechat-visible.swift',
  'scripts/wechat-background.swift',
  'server/wechat-background.ts',
  'server/desktop.ts',
  'server/desktop-rules.ts',
  'server/android-signal.ts',
  'server/android-bridge.ts',
  'scripts/android-build.sh',
  'scripts/windows/program.cs',
  'scripts/windows/wechatbackground.csproj',
  'scripts/windows/package.mjs',
  'scripts/sync-signals.mjs',
  'server/project-run.ts',
  'server/project-types.ts',
  'server/acceptance.ts',
  'server/codex.ts',
  'server/team.ts',
  'server/team-cli.ts',
  'server/meter.ts',
  'server/engine.ts',
  'server/checks.ts',
  'server/domain.ts',
  'server/dialogue.ts',
  'server/mind.ts',
  'server/evidence.ts',
  'server/learning.ts',
  'server/main.ts',
  'server/project-history.ts',
  'server/projects.ts',
  'server/priorities.ts',
  'server/activity-rank.ts',
  'server/patrol-host.ts',
  'server/patrol.ts',
  'build.mjs'
])

export function changes(
  base: string,
  candidate: string,
  baseDigest?: string,
  project?: Project
): Changes & { command?: string } {
  const before = manifest(base, true),
    after = manifest(candidate, true)
  if (baseDigest !== undefined && digest(before) !== baseDigest)
    throw new ProtectionError('原始基线发生变化，拒绝采纳或回写')
  // Only the pinned baseline determines whether self-protection applies.
  const pkg = readMetadata(join(base, 'package.json'))
  const paths = new Set(before.keys())
  const self = isOpenGod(pkg, paths)
  if (self) {
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      // The parser becomes part of the privacy boundary only when a chat bridge is installed.
      const chatReader =
        paths.has('server/chat-host.ts') && name.toLowerCase() === 'server/chat-perception.ts'
      if (
        (securityFiles.has(name.toLowerCase()) ||
          name.toLowerCase().startsWith('android/') ||
          chatReader) &&
        before.get(name) !== after.get(name)
      )
        throw new ProtectionError('拒绝改动 OpenGod 安全关键文件 ' + name)
    }
  }
  const files: string[] = []
  let patch = ''
  for (const name of before.keys()) if (!after.has(name)) fail('不能删除文件 ' + name)
  for (const [name, signature] of after) {
    if (before.get(name) === signature) continue
    if (before.has(name) && protectedName.test('/' + name))
      fail('不能改动已有测试、锁文件或执行配置 ' + name)
    if (
      /(^|\/)\./.test(name) ||
      /^(?:package\.json|tsconfig[^/]*\.json|Makefile|Cargo\.(toml|lock)|go\.(mod|sum)|requirements[^/]*\.txt|AGENTS\.md)$/i.test(
        basename(name)
      )
    )
      fail('不能引入隐藏配置或指令文件 ' + name)
    if (
      lstatSync(join(candidate, name)).size + (before.has(name) ? lstatSync(join(base, name)).size : 0) >
      1200000
    )
      fail('只支持文本改动，文件过大或含二进制数据 ' + name)
    const old = before.has(name) ? readFileSync(join(base, name)) : Buffer.alloc(0)
    const next = readFileSync(join(candidate, name))
    if (
      old.includes(0) ||
      next.includes(0) ||
      old.length + next.length > 1200000 ||
      !Buffer.from(next.toString()).equals(next)
    )
      fail('只支持文本改动，文件过大或含二进制数据 ' + name)
    if (files.length >= 60) fail('单次交付最多 60 个文件')
    const part = createTwoFilesPatch(
      before.has(name) ? 'a/' + name : '/dev/null',
      'b/' + name,
      old.toString(),
      next.toString(),
      undefined,
      undefined,
      { timeout: 1000 }
    )
    if (!part || part.length + patch.length > 350000) fail('变更范围过大，请缩小任务')
    patch += part
    files.push(name)
  }
  const diff = { files, patch, digest: digest(after) }
  if (!self || project?.config.automatic !== true) return diff
  const locked = project.config.command
  if (!baseDigest || locked !== discoverTests(pkg, paths).defaultCommand || !locked)
    throw new ProtectionError('无法核实自动验收基线命令')
  // Existing tests cannot change, so direct units in this diff are all additions.
  const added = new Set(files.filter(directUnit))
  for (const name of project.files.filter(directUnit))
    if (!added.has(name)) throw new ProtectionError('不能删除或改名已纳入的单测 ' + name)
  for (const name of added)
    if (!safeUnit(name)) throw new ProtectionError('新增测试路径不符合命令白名单 ' + name)
  const command = [locked, ...[...added].sort()].join(' ')
  validateCommand(command)
  return { ...diff, command }
}

// The original base is never modified. Compare all included files before writing any path.
// A partial commit after a host crash is treated as a conflict on the next attempt.
export function deliver(store: string, p: Project, expected: string) {
  const dest = p.config.root
  const c = changes(p.base, p.snapshot, p.baseDigest, p)
  if (c.command && c.command !== p.tests.at(-1)?.command) fail('复测命令不完整，拒绝回写')
  if (!c.files.length || hash(c.patch) !== expected || c.digest !== p.artifact)
    fail('已验收副本发生变化，拒绝回写')
  const before = manifest(p.base, true)
  if (digest(before) !== p.baseDigest) fail('原始基线有变化，拒绝回写')
  if (!p.config.apply) return 'copy'
  if (inspectProject(dest, store).fingerprint !== p.config.fingerprint) return 'conflict'
  const active = manifest(dest)
  if (digest(active) === c.digest) return 'applied'
  if (p.baseDigest !== digest(active)) return 'conflict'
  for (const name of c.files) {
    if (before.has(name)) {
      if ((lstatSync(join(dest, name)).mode & 0o777) !== (lstatSync(join(p.base, name)).mode & 0o777))
        return 'conflict'
    } else if (lstatSync(join(dest, name), { throwIfNoEntry: false })) return 'conflict'
  }
  const staged: { name: string; temp: string; dest: string; value: string; replaced: boolean }[] = []
  try {
    for (const name of c.files) {
      const dst = join(dest, name)
      let parent = dest
      for (const part of name.split('/').slice(0, -1)) {
        parent = join(parent, part)
        if (!lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent)
        if (!dir(parent) || realpathSync(parent) !== parent) fail('写入目录发生变化')
      }
      const temp = join(parent, '.opengod-' + randomUUID())
      copyFile(join(p.snapshot, name), temp)
      staged.push({ name, temp, dest: dst, value: sha(temp), replaced: false })
      if (before.has(name)) chmodSync(temp, lstatSync(join(p.base, name)).mode & 0o777)
    }
    if (changes(p.base, p.snapshot, p.baseDigest).digest !== p.artifact) fail('写入前副本发生变化')
    for (const s of staged) {
      if (
        realpathSync(dirname(s.dest)) !== dirname(s.dest) ||
        sha(s.temp) !== s.value ||
        s.value !== sha(join(p.snapshot, s.name))
      )
        fail('文件在回写前发生变化')
      if (before.has(s.name)) {
        if (!file(s.dest) || lstatSync(s.dest).nlink !== 1 || sha(s.dest) !== before.get(s.name))
          fail('原文件已改变')
        renameSync(s.temp, s.dest)
        s.replaced = true
      } else {
        // Atomic create, with no overwrite even if a new path appears during delivery.
        linkSync(s.temp, s.dest)
        s.replaced = true
        unlinkSync(s.temp)
      }
    }
    if (digest(manifest(dest)) !== p.artifact) fail('回写后复查失败')
    return 'applied'
  } catch (err) {
    for (const s of staged.reverse()) {
      if (s.replaced && file(s.dest) && realpathSync(s.dest) === s.dest && sha(s.dest) === s.value) {
        if (before.has(s.name)) {
          copyFile(join(p.base, s.name), s.temp)
          renameSync(s.temp, s.dest)
        } else unlinkSync(s.dest)
      }
    }
    throw err
  } finally {
    for (const s of staged) if (file(s.temp) && realpathSync(s.temp) === s.temp) unlinkSync(s.temp)
  }
}
