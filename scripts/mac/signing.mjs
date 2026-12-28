// Only use existing Apple developer identities. Never import a key, change trust or reset TCC.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requirement, signingPlan } from './continuity.mjs'

const tool = '/usr/bin/codesign'
const bundle = 'local.opengod.desktop'
const run = (file, args) =>
  execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 })
export function configuration(env, flags, execute = run) {
  const plan = signingPlan(env)
  const signed = plan.identity !== '-'
  if (flags.includes('--upgrade') && !plan.upgrade)
    throw Error('升级打包需要 OPENGOD_MAC_PREVIOUS_APP 和 OPENGOD_MAC_SIGN_IDENTITY。')
  if (flags.includes('--signed') && !signed)
    throw Error('请通过 OPENGOD_MAC_SIGN_IDENTITY 指定已安装的开发者证书指纹。')
  if (signed) {
    const output = execute('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'])
    const available = output.split(/\r?\n/).some((line) => {
      const match =
        /^\s*\d+\)\s+([a-f0-9]{40})\s+"(?:Apple Development|Developer ID Application): .+"\s*$/i.exec(
          line
        )
      return match?.[1].toUpperCase() === plan.identity
    })
    if (!available) throw Error('未找到指定的有效 Apple 开发者签名身份，已停止打包。')
  }
  return {
    ...plan,
    signed,
    bundle: signed ? bundle : bundle + '.preview',
    previous: env.OPENGOD_MAC_PREVIOUS_APP
  }
}

// Validate both the sealed bundle identifier and the signing origin before checking continuity.
function inspect(app, execute) {
  const path = resolve(app)
  const id = execute('/usr/bin/plutil', [
    '-extract',
    'CFBundleIdentifier',
    'raw',
    join(path, 'Contents', 'Info.plist')
  ]).trim()
  if (id !== bundle) throw Error('应用标识不属于 OpenGod 正式版。')
  execute(tool, ['--verify', '--strict', '--deep', path])
  const rule = requirement(execute(tool, ['-d', '-r-', path]))
  if (/^cdhash\b/i.test(rule))
    throw Error('临时签名无法保留跨版本授权。首次切换请单独构建签名版并重新授权。')
  execute(tool, [
    '--verify',
    '--strict',
    '-R=identifier "' + bundle + '" and anchor apple generic',
    path
  ])
  return { path, rule }
}

export function compatible(previous, next, execute = run) {
  if (realpathSync(previous) === realpathSync(next))
    throw Error('当前版本和候选版本必须是两个不同的应用。')
  const a = inspect(previous, execute),
    b = inspect(next, execute)
  try {
    // The OS evaluates each binary against the other release's designated requirement.
    // String equality alone is insufficient, e.g. during certificate renewal.
    for (const [from, to] of [
      [a, b],
      [b, a]
    ])
      execute(tool, ['--verify', '--strict', '-R=' + from.rule, to.path])
  } catch {
    throw Error('两个版本的签名要求不兼容，已停止升级。')
  }
}
export function signApp(app, plan, execute = run) {
  const root = resolve(app)
  const reader = join(root, 'Contents', 'Resources', 'app', 'scripts', 'wechat-background')
  const args = ['--force', '--sign', plan.identity]
  // Leave third-party signatures intact. Seal our own nested code before the outer app.
  if (plan.signed) execute(tool, [...args, reader])
  execute(tool, [...args, root])
  if (plan.upgrade) compatible(plan.previous, root, execute)
  else if (plan.signed) inspect(root, execute)
  else execute(tool, ['--verify', '--strict', '--deep', root])
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw Error('用法：node scripts/mac/signing.mjs 当前.app 新版.app')
  compatible(process.argv[2], process.argv[3])
  console.log('两个版本的签名均有效，且相互满足指定要求。')
}
