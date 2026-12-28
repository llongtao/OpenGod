import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten'
import { isDeepStrictEqual } from 'node:util'
import { expectedCases, type Check, type Item } from './domain.ts'

// Each case gets a fresh WASM runtime with no host capabilities. Expected values
// never enter the guest. Only primitives cross back into the coordinator.
export async function verify(i: Item): Promise<Check[]> {
  const js = await getQuickJS()
  const cases = expectedCases(i)
  function run(code: string, input: unknown, expected: unknown) {
    const vm = js.newContext()
    vm.runtime.setMemoryLimit(4 * 1024 * 1024)
    vm.runtime.setMaxStackSize(192 * 1024)
    vm.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 120))
    try {
      const data = JSON.stringify(input)
      // Compile the harness separately so candidate syntax cannot escape into it.
      const test = vm.evalCode(
        `(()=>{const encode=JSON.stringify.bind(JSON),data=JSON.parse(${JSON.stringify(data)});return f=>{const result=f(data);if(result===undefined||typeof result==="function"||typeof result==="number"&&!Number.isFinite(result))return "";return encode([result,data])}})()`
      )
      if (test.error) {
        test.error.dispose()
        return '无法初始化测试'
      }
      const candidate = vm.evalCode(`(${code}\n)`)
      if (candidate.error) {
        candidate.error.dispose()
        test.value.dispose()
        return '函数解析失败'
      }
      if (vm.typeof(candidate.value) !== 'function') {
        candidate.value.dispose()
        test.value.dispose()
        return '需要函数'
      }
      const ret = vm.callFunction(test.value, vm.undefined, candidate.value)
      candidate.value.dispose()
      test.value.dispose()
      if (ret.error) {
        ret.error.dispose()
        return '运行错误或超时'
      }
      try {
        if (vm.typeof(ret.value) !== 'string') return '返回格式错误'
        const [actual, after] = JSON.parse(vm.getString(ret.value))
        if (!isDeepStrictEqual(after, input)) return '修改了输入'
        return isDeepStrictEqual(actual, expected) ? '通过' : '结果不符'
      } finally {
        ret.value.dispose()
      }
    } catch {
      return '执行失败'
    } finally {
      vm.dispose()
    }
  }
  const checks = cases.map((c) => {
    const before = run(i.spec.source!, c.input, c.expected)
    const after = run(i.results.at(-1)!.text, c.input, c.expected)
    return { label: c.label, ok: after === '通过', detail: `原版${before} → 新版${after}`, before }
  })
  const invalid = checks.some((c) =>
    ['函数解析失败', '无法初始化测试', '需要函数', '执行失败'].includes(c.before)
  )
  const repro = checks.filter((c) => c.before !== '通过').length
  return [
    {
      label: '复现原问题',
      ok: !invalid && repro > 0,
      detail: invalid ? '原函数或检查环境无效，不能证明问题已复现' : `原版有 ${repro} 个样例未通过`
    },
    ...checks.map(({ before, ...check }) => check)
  ]
}
