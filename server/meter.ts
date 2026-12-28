export type Meter = { input: number; output: number; cached: number; thinking: number; total: number }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function usageOf(provider: 'codex' | 'gemini' | 'devin', data: unknown): Meter | undefined {
  if (provider !== 'codex' && provider !== 'gemini' && provider !== 'devin') return undefined
  if (!isObject(data) || (provider === 'codex' && data.type !== 'turn.completed')) return undefined
  const usage = data.usage
  if (!isObject(usage)) return undefined

  const { input_tokens: input, output_tokens: output } = usage
  if (!isCount(input) || !isCount(output)) return undefined

  function optionalCount(fields: Record<string, unknown>, primary: string, alias: string) {
    const first = primary in fields ? fields[primary] : 0
    const second = alias in fields ? fields[alias] : 0
    if (!isCount(first) || !isCount(second)) return undefined
    return primary in fields ? first : second
  }

  const cached = optionalCount(usage, 'cache_read_tokens', 'cached_input_tokens')
  const thinking = optionalCount(usage, 'thinking_tokens', 'reasoning_output_tokens')
  if (cached === undefined || thinking === undefined) return undefined

  const total =
    'total_tokens' in usage
      ? usage.total_tokens
      : input + output + (provider === 'gemini' ? thinking : 0)
  if (!isCount(total)) return undefined
  return { input, output, cached, thinking, total }
}
