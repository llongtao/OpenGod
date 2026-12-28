import test from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore Node loads the packaging script directly.
import { requirement, signingPlan } from '../scripts/mac/continuity.mjs'

test('签名计划只接受明确的证书指纹；未配置时保留本地试用包，升级构建不得降级', () => {
  const identity = 'A9'.repeat(20)
  assert.deepEqual(signingPlan({}), { identity: '-', upgrade: false })
  assert.deepEqual(signingPlan({ OPENGOD_MAC_SIGN_IDENTITY: identity.toLowerCase() }), {
    identity,
    upgrade: false
  })
  assert.deepEqual(
    signingPlan({
      OPENGOD_MAC_SIGN_IDENTITY: identity,
      OPENGOD_MAC_PREVIOUS_APP: '/Applications/OpenGod.app'
    }),
    { identity, upgrade: true }
  )
  for (const bad of ['', '-', 'developer id', ' ' + identity, identity + '\n', 'a'.repeat(39)])
    assert.throws(() => signingPlan({ OPENGOD_MAC_SIGN_IDENTITY: bad }))
  for (const path of ['', 'relative.app', '/tmp/test', '/tmp/../fake.app', '/tmp/foo.app\n'])
    assert.throws(() =>
      signingPlan({ OPENGOD_MAC_SIGN_IDENTITY: identity, OPENGOD_MAC_PREVIOUS_APP: path })
    )
  assert.throws(() => signingPlan({ OPENGOD_MAC_PREVIOUS_APP: '/Applications/OpenGod.app' }))
})
test('提取 codesign 的唯一指定要求，保持表达式完整，拒绝空缺或歧义', () => {
  const rule =
    'identifier "local.opengod.desktop" and anchor apple generic and certificate leaf[subject.OU] = ABCDE'
  assert.equal(requirement('Executable=/test\n' + 'designated => ' + rule + '\n'), rule)
  assert.equal(requirement('# designated => cdhash H"abcd"\n'), 'cdhash H"abcd"')
  for (const bad of [
    '',
    'designated =>  ',
    'designated => x\ndesignated => y',
    'designated => x\0y',
    'no designated => y',
    'designated => x\n# designated => z'
  ])
    assert.throws(() => requirement(bad))
})

// @ts-ignore Packaging helpers have no TypeScript runtime dependency.
import { configuration, compatible, signApp } from '../scripts/mac/signing.mjs'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const fp = 'B8'.repeat(20)
const signed = { OPENGOD_MAC_SIGN_IDENTITY: fp }
const list = () =>
  `  1) ${fp} "Developer ID Application: Example (FAKETEAM01)"\n  1 valid identities found\n`
test('正式打包无证书或未提供升级基准时停止，试用包不占用已授权标识', () => {
  assert.equal(
    configuration({}, [], () => {
      throw Error('意外访问钥匙串')
    }).bundle,
    'local.opengod.desktop.preview'
  )
  assert.throws(() => configuration({}, ['--signed'], list))
  assert.throws(() => configuration(signed, ['--upgrade'], list))
  assert.throws(() => configuration(signed, [], () => ''), /未找到/)
  assert.throws(
    () =>
      configuration(signed, [], () =>
        list().replace('Developer ID Application', 'Developer ID Installer')
      ),
    /未找到/
  )
  assert.throws(() => configuration(signed, [], () => list().replace(fp, 'CD'.repeat(20))), /未找到/)
  for (const name of ['Developer ID Application', 'Apple Development']) {
    const plan = configuration(signed, ['--signed'], () =>
      list().replace('Developer ID Application', name)
    )
    assert.equal(plan.bundle, 'local.opengod.desktop')
    assert.equal(plan.identity, fp)
  }
})
test('签名顺序、两个方向的指定要求检查和单向不兼容拒绝', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'og-sign-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const old = join(temp, 'OpenGod 1.app'),
    next = join(temp, 'OpenGod 2.app')
  mkdirSync(old)
  mkdirSync(next)
  const plan = configuration(
    { ...signed, OPENGOD_MAC_PREVIOUS_APP: old },
    ['--signed', '--upgrade'],
    list
  )
  const calls: string[][] = []
  const exec = (file: string, args: string[]) => {
    calls.push(args)
    if (file === '/usr/bin/plutil') return 'local.opengod.desktop'
    assert.equal(file, '/usr/bin/codesign')
    if (args[0] === '-d')
      return (
        'designated => identifier "local.opengod.desktop" and ' + (args.at(-1) === old ? 'OLD' : 'NEW')
      )
    return ''
  }
  signApp(next, plan, exec)
  assert.deepEqual(
    calls.filter((c) => c.includes('--sign')).map((c) => c.at(-1)),
    [join(next, 'Contents/Resources/app/scripts/wechat-background'), next]
  )
  const rules = calls.filter((c) => c[2]?.endsWith(' OLD') || c[2]?.endsWith(' NEW'))
  assert.deepEqual(
    rules.map((c) => [c[2], c.at(-1)]),
    [
      ['-R=identifier "local.opengod.desktop" and OLD', next],
      ['-R=identifier "local.opengod.desktop" and NEW', old]
    ]
  )
  assert.throws(() => compatible(old, old, exec))
  for (const [flag] of rules.map((c) => [c[2]]))
    assert.throws(
      () =>
        compatible(old, next, (file: string, args: string[]) => {
          if (args.includes(flag)) throw Error('mismatch')
          return exec(file, args)
        }),
      /不兼容/
    )
  assert.throws(
    () =>
      compatible(old, next, (file: string, args: string[]) =>
        args.includes('-r-') ? '# designated => cdhash H"abc"' : exec(file, args)
      ),
    /临时签名/
  )
  assert.throws(
    () =>
      compatible(old, next, (file: string, args: string[]) =>
        file === '/usr/bin/plutil' ? 'wrong.app' : exec(file, args)
      ),
    /标识/
  )
  assert.throws(
    () =>
      compatible(old, next, (file: string, args: string[]) => {
        if (args.includes('--deep')) throw Error('invalid seal')
        return exec(file, args)
      }),
    /invalid seal/
  )
})

test(
  'Mac 系统签名核验使用真实 codesign，拒绝不同标识的程序',
  { skip: process.platform !== 'darwin' },
  async () => {
    const { execFileSync } = await import('node:child_process')
    const codesign = (...args: string[]) =>
      execFileSync('/usr/bin/codesign', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const src = '/usr/bin/true'
    const rule = requirement(codesign('-d', '-r-', src))
    codesign('--verify', '--strict', '-R=' + rule, src)
    assert.throws(() => codesign('--verify', '--strict', '-R=' + rule, '/usr/bin/false'))
  }
)
