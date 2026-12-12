/** Hub、桌面和研发服务共用的 JSON 字段与配置校验。 */
import { z } from 'zod'

export const Key = z.string().regex(/^[a-zA-Z0-9][\w.@-]{0,119}$/)
export const Commit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
export const Phase = z.enum(['spec', 'implement', 'review', 'merge', 'done', 'cancelled'])
export const Mode = z.enum(['feature', 'fix', 'review'])
export const Kind = z.enum(['role', 'scenario', 'team'])
const label = z.string().trim().min(1).max(160)
const notes = z.string().trim().min(1).max(4000)
const keys = z.array(Key).max(64).refine(items => new Set(items).size === items.length)
const common = { id: Key, name: label, revision: z.number().int().min(0), published: z.boolean() }
const roles = {
  specRole: Key.optional(), implementRole: Key.optional(), reviewRole: Key,
}

export const Entry = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('role'), instructions: notes, capabilities: keys, runtimeVersion: z.string().min(1).max(120).optional() }),
  z.strictObject({ ...common, kind: z.literal('scenario'), mode: Mode, instructions: notes }),
  z.strictObject({ ...common, kind: z.literal('team'), scenario: Key, ...roles }),
])
export type Entry = z.infer<typeof Entry>
export type Team = Extract<Entry, { kind: 'team' }>
export type Scenario = Extract<Entry, { kind: 'scenario' }>

export const Artifact = z.strictObject({
  change: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
  capability: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
  commit: Commit,
  acceptance: z.array(label).min(1).max(24).refine(values => new Set(values).size === values.length),
})
export const Red = z.strictObject({ job: z.number().int().positive(), reason: notes })
export const Coverage = z.array(z.strictObject({ scenario: label, test: label, job: z.number().int().positive() })).min(1).max(24)
export const Start = z.strictObject({
  op: z.literal('start'), project: Key, team: Key, request: z.uuid(),
  title: label, issue: label, mr: z.number().int().positive().optional(),
})
const mutation = { id: z.uuid(), revision: z.number().int().min(1) }
export const Action = z.discriminatedUnion('op', [
  Start,
  z.strictObject({ ...mutation, op: z.literal('inspect'), spec: Artifact.omit({ acceptance: true }) }),
  z.strictObject({ op: z.literal('save'), entry: Entry }),
  z.strictObject({ ...mutation, op: z.literal('spec'), artifact: Artifact }),
  z.strictObject({ ...mutation, op: z.literal('implementation'), mr: z.number().int().positive(), red: Red, coverage: Coverage }),
  z.strictObject({ ...mutation, op: z.literal('review'), note: notes }),
  z.strictObject({ ...mutation, op: z.literal('complete') }),
  z.strictObject({ ...mutation, op: z.literal('dispatch') }),
  z.strictObject({ ...mutation, op: z.literal('reopen'), note: notes }),
  z.strictObject({ ...mutation, op: z.literal('cancel'), note: notes }),
])
export type Action = z.infer<typeof Action>

const Dispatch = z.strictObject({ request: z.uuid(), actor: label, role: Key,
  roleVersion: z.string().min(1).max(120), task: z.string().trim().min(1).max(8000), link: z.url().optional() })
export const Run = z.strictObject({
  id: z.uuid(), request: z.uuid(), revision: z.number().int().positive(), project: Key,
  title: label, issue: label, creator: label, phase: Phase, base: Commit,
  binding: z.strictObject({
    gitlabProject: z.number().int().positive(), branch: label, profile: label.optional(),
    junit: z.boolean(),
  }).optional(),
  team: Entry.refine((entry): entry is Team => entry.kind === 'team'),
  scenario: Entry.refine((entry): entry is Scenario => entry.kind === 'scenario'),
  roleRevisions: z.record(Key, z.number().int().min(1)),
  artifact: Artifact.optional(), specBy: label.optional(),
  mr: z.number().int().positive().optional(), head: Commit.optional(), implementationBy: label.optional(),
  red: Red.optional(), coverage: Coverage.optional(), reviewBy: label.optional(), reviewNote: notes.optional(),
  merged: Commit.optional(), dispatch: Dispatch.optional(),
  history: z.array(z.strictObject({
    by: label, at: z.iso.datetime(), op: Key, note: z.string().max(4000).optional(),
  })),
})
export type Run = z.infer<typeof Run>
export const Access = z.strictObject({
  user: label, jiraUser: label.optional(), configure: z.boolean(),
  projects: z.array(z.strictObject({ id: Key, name: label, gitlabProject: z.number().int().positive().optional(),
    develop: z.boolean(), approve: z.boolean(), review: z.boolean() })),
})
export type Access = z.infer<typeof Access>
export const Dashboard = z.strictObject({
  access: Access, catalog: z.array(Entry), runs: z.array(Run),
  capabilities: z.array(z.strictObject({ id: Key, name: label })),
})
export type Dashboard = z.infer<typeof Dashboard>

export const endpointPath = '/api/nova-dev-workbench'
export const versionHeader = 'x-nova-workbench-version'
export const wireVersion = '1'
export const maxBody = 128 * 1024
