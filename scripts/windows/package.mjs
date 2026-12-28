import { packRuntime } from '../package-runtime.mjs'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const cache = resolve('.local/windows-assets')
mkdirSync(cache, { recursive: true })
const zip = join(cache, 'node.zip')
if (!existsSync(zip))
  run(
    'curl',
    '--proto',
    '=https',
    '--proto-redir',
    '=https',
    '-fsSL',
    '--max-time',
    '300',
    'https://nodejs.org/dist/v24.14.0/node-v24.14.0-win-x64.zip',
    '-o',
    zip
  )
if (
  createHash('sha256').update(readFileSync(zip)).digest('hex') !==
  '313fa40c0d7b18575821de8cb17483031fe07d95de5994f6f435f3b345f85c66'
)
  throw Error('Node 校验失败')
const nuget = process.env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages')
const runtime = join(nuget, 'microsoft.windowsdesktop.app.runtime.win-x64', '8.0.27')
mkdirSync('build', { recursive: true })
const out = mkdtempSync('build/windows-')
const root = join(out, 'OpenGod')
const notices = join(root, 'Notices')
mkdirSync(notices, { recursive: true })
packRuntime(root, notices)
run(
  'dotnet',
  'publish',
  'scripts/windows/WechatBackground.csproj',
  '-c',
  'Release',
  '-o',
  join(root, 'scripts/windows'),
  '-p:BaseIntermediateOutputPath=' + join(cache, 'obj/'),
  '-p:BaseOutputPath=' + join(cache, 'bin/'),
  '-p:DebugType=None',
  '-p:DebugSymbols=false',
  ...(existsSync(runtime) ? ['--source', nuget] : [])
)
const core = join(nuget, 'microsoft.netcore.app.runtime.win-x64', '8.0.27')
cpSync(join(core, 'LICENSE.TXT'), join(notices, 'dotnet-LICENSE.txt'))
cpSync(join(core, 'THIRD-PARTY-NOTICES.TXT'), join(notices, 'dotnet-THIRD-PARTY-NOTICES.txt'))
cpSync(join(runtime, 'LICENSE'), join(notices, 'windowsdesktop-LICENSE.txt'))
run('unzip', '-jo', zip, 'node-v24.14.0-win-x64/node.exe', '-d', root)
run('unzip', '-jo', zip, 'node-v24.14.0-win-x64/LICENSE', '-d', notices)
writeFileSync(
  join(root, 'OpenGod.cmd'),
  '@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\nset "PATH=%~dp0;%PATH%"\r\n"%~dp0node.exe" server/main.ts --desktop\r\nif errorlevel 1 pause\r\n'
)
const filename = 'OpenGod-' + JSON.parse(readFileSync('package.json')).version + '-lite-win-x64.zip'
execFileSync('zip', ['-q', '-r', filename, 'OpenGod'], { cwd: out })
console.log(join(out, filename))
