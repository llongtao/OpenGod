import { z } from 'zod'
import type { Decision } from './domain.ts'

export const standardsSchema = z
  .array(z.string().trim().min(1).max(160).regex(/^[^\r\n]+$/))
  .max(10)
  .refine((lines) => new Set(lines).size === lines.length, '请合并重复标准')

export const selection = z.strictObject({
  standards: z.strictObject({
    previous: z.string().length(64),
    lines: standardsSchema
  }).optional(),
  root: z.string().min(1).max(4096),
  command: z.string().trim().min(1).max(65536),
  automatic: z.boolean().optional(),
  continuous: z.boolean().optional(),
  pace: z.strictObject({
    calls: z.number().int().min(1).max(12),
    minutes: z.number().int().min(1).max(1440)
  }).optional(),
  fingerprint: z.string().length(64),
  apply: z.boolean()
})
export type Selection = z.infer<typeof selection>
export type ProjectInfo = {
  files: number
  bytes: number
  root: string
  branch: string
  identity: string
  fingerprint: string
  commands: string[]
  defaultCommand: string
  excluded: string[]
  reason: string
}
export type Discovery = {
  patrolId: string
  digest: string
  source: 'suite' | 'audit'
  evidence: string
  witness?: string
  confirmedAt: number
  confirmations: { code: number | null; elapsed: number; reason: string }[]
}
export type TestEvidence = {
  witness?: { ok: boolean; sha: string; elapsed: number }
  command?: string
  classification?: 'passed' | 'environment' | 'code' | 'unknown'
  reason?: string
  ok: boolean
  code: number | null
  output: string
  elapsed: number
}
export type Changes = { files: string[]; patch: string; digest: string }
export type Project = {
  discovery?: Discovery
  standards?: string[]
  config: Selection
  branch: string
  identity: string
  baseDigest: string
  base: string
  snapshot: string
  excluded?: string[]
  baseline?: TestEvidence
  previousBaselines?: TestEvidence[]
  retest?: boolean
  tests: TestEvidence[]
  history: Decision[]
  completed: string[]
  repairing: boolean
  ready: boolean
  resolution?: 'retry' | 'conflict'
  applied?: boolean
  artifact?: string
  files: string[]
}
export const stepResponse = z.strictObject({
  summary: z.string(),
  question: z.string(),
  options: z.array(z.strictObject({ label: z.string(), impact: z.string() })),
  recommended: z.number().int(),
  reason: z.string()
})
export type StepResponse = z.infer<typeof stepResponse>
export type StepResult = {
  report: StepResponse
  snapshot: string
  changes?: Changes
  test?: TestEvidence
  failure?: string
}
export class ProjectError extends Error {}
