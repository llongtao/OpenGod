import { normalize } from './recall.ts'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Dialogue } from './dialogue.ts'
import { hash } from './domain.ts'
import type { readAgentMemory } from './agent-memory.ts'
import { Conflict } from './engine.ts'

const selection = z.strictObject({
  scope: z.enum(['手动交代', '手动协作']),
  ids: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(1)
    .max(12)
})

export function memoryChoices(
  dialogue: Dialogue,
  automatic: boolean,
  rows: Awaited<ReturnType<typeof readAgentMemory>>
) {
  const memory = dialogue.memory(true)
  if (!memory.enabled) throw new Conflict('长期记忆已停用')
  const scope = automatic ? '手动协作' : '手动交代'
  const known = memory.preferences.filter((p) => !p.origin || p.origin === scope)
  const limit = 12
  const candidates = rows
    .filter((row) => !known.some((p) => normalize(p.text) === normalize(row.text)))
    .map(({ agent, text }) => ({ id: hash(JSON.stringify([scope, agent, text])), agent, text }))
  return { scope, candidates, limit }
}

export function saveChoices(
  dialogue: Dialogue,
  preview: ReturnType<typeof memoryChoices>,
  input: unknown
) {
  const { scope, ids } = selection.parse(input)
  const selected = preview.candidates.filter((row) => ids.includes(row.id))
  if (scope !== preview.scope || ids.length !== selected.length)
    throw new Conflict('可用记忆或分工设置已变化，请重新预览')
  if (selected.length > preview.limit) throw new Conflict('记忆空间不足，请先移除旧记忆')
  dialogue.mind.invalidate()
  const insert = dialogue.db.prepare('INSERT INTO learned VALUES(?,?,?,?,NULL,?,0)')
  const at = Date.now()
  for (const { agent, text } of selected) {
    const id = randomUUID()
    insert.run(id, scope, 'import:' + agent + ':' + id, text, at)
  }
}
