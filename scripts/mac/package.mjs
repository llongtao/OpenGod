import { configuration, signApp } from './signing.mjs'
import { packRuntime } from '../package-runtime.mjs'
// Local personal build. Keep the upstream desktop application and its signatures intact.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('../../', import.meta.url)))
if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.version !== 'v24.14.0')
  throw Error('请在 Apple Silicon 上使用 Node 24.14.0 构建')
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const signing = configuration(process.env, process.argv.slice(2))
if (!signing.signed)
  console.warn('本地试用包使用独立标识和临时签名，仅供测试。请勿覆盖已授权的正式版本。')
const cache = '.local/mac-assets'
mkdirSync(cache, { recursive: true })
function asset(name, url, digest) {
  const file = join(cache, name)
  if (!existsSync(file))
    run(
      '/usr/bin/curl',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      '--max-time',
      '420',
      '-fsSL',
      url,
      '-o',
      file
    )
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== digest)
    throw Error('校验失败 ' + name)
  return file
}
const lite = process.argv.includes('--lite')
const release = 'https://github.com/hicccc77/WeFlow/releases/download/v1.7.0/'
const archive = 'WeFlow-Lite-1.7.0-macos-arm64.zip'
const zip = lite
  ? null
  : asset(archive, release + archive, 'fe5f933bc6c65f60e408732651dbb82a3a2bd1aa03e2f0cd3b4c069ab9c3abef')
const upstreamLicense = lite
  ? null
  : asset(
      'WeFlow-LICENSE',
      'https://raw.githubusercontent.com/hicccc77/WeFlow/v1.7.0/LICENSE',
      '9ce32add243d0296f85152eb573fff9e8bbb8dd3a6d9874dd4d2aa818e9c2724'
    )
const nodeLicense = asset(
  'Node-LICENSE',
  'https://raw.githubusercontent.com/nodejs/node/v24.14.0/LICENSE',
  '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18'
)
const pkg = JSON.parse(readFileSync('package.json'))
mkdirSync('build', { recursive: true })
const output = mkdtempSync('build/mac-')
const appName = signing.signed ? 'OpenGod' : 'OpenGod Preview'
const app = join(output, appName + '.app')
const contents = join(app, 'Contents')
const helpers = join(contents, 'Helpers')
const root = join(contents, 'Resources/app')
const notices = join(contents, 'Resources/Notices')
for (const dir of [root, helpers, notices, join(contents, 'MacOS')]) mkdirSync(dir, { recursive: true })
packRuntime(root, notices)
if (existsSync('build/android/OpenGod.apk')) {
  mkdirSync(join(root, 'android'), { recursive: true })
  cpSync('build/android/OpenGod.apk', join(root, 'android/OpenGod.apk'))
  cpSync('android/NOTICE.txt', join(notices, 'ZXing.txt'))
}
mkdirSync(join(root, 'scripts'), { recursive: true })
cpSync('scripts/wechat-visible.swift', join(root, 'scripts/wechat-visible.swift'))
cpSync('docs/wechat-mcp-LICENSE.txt', join(notices, 'wechat-mcp-LICENSE.txt'))
run(
  '/usr/bin/swiftc',
  '-target',
  'arm64-apple-macosx13.0',
  'scripts/wechat-background.swift',
  '-o',
  join(root, 'scripts/wechat-background')
)
if (!lite) {
  cpSync(upstreamLicense, join(notices, 'WeFlow-LICENSE'))

  writeFileSync(
    join(notices, 'WeFlow.txt'),
    'WeFlow-Lite 1.7.0 by hicccc77 and contributors\nhttps://github.com/hicccc77/WeFlow/releases/tag/v1.7.0\nUnmodified macOS application, distributed separately inside this personal build.\nCC BY-NC-SA 4.0, see WeFlow-LICENSE.\n'
  )
  run('/usr/bin/ditto', '-x', '-k', zip, helpers)
  const client = join(helpers, 'WeFlow-Lite.app')
  run('/usr/bin/codesign', '--verify', '--deep', '--strict', client)
}
cpSync(nodeLicense, join(notices, 'Node-LICENSE'))
// setup-node provides a native arm64 binary, while the macOS installer can be universal.
const architectures = execFileSync('/usr/bin/lipo', ['-archs', process.execPath], { encoding: 'utf8' }).trim()
if (architectures === 'arm64') cpSync(process.execPath, join(helpers, 'node'))
else run('/usr/bin/lipo', process.execPath, '-thin', 'arm64', '-output', join(helpers, 'node'))
run('/usr/bin/codesign', '--verify', '--strict', join(helpers, 'node'))
run(
  '/usr/bin/swiftc',
  '-target',
  'arm64-apple-macosx13.0',
  'scripts/mac/OpenGod.swift',
  '-o',
  join(contents, 'MacOS/OpenGod')
)
writeFileSync(
  join(contents, 'Info.plist'),
  `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${signing.bundle}</string>
<key>CFBundleName</key><string>${appName}</string>
<key>CFBundleExecutable</key><string>OpenGod</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>${pkg.version}</string>
<key>CFBundleShortVersionString</key><string>${pkg.version}</string>
<key>NSLocalNetworkUsageDescription</key><string>接收已配对安卓手机发送的脱敏通知事件。</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>13.0</string>
</dict></plist>`
)
signApp(app, signing)
if (signing.upgrade) console.log('已通过新旧签名双向验证')
const target = join(
  output,
  'OpenGod-' +
    pkg.version +
    (lite ? '-lite' : '') +
    (signing.signed ? '' : '-preview') +
    '-mac-arm64.zip'
)
run('/usr/bin/ditto', '-c', '-k', '--keepParent', app, target)
console.log('本地自用包', target)
