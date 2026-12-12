/** AI Hub 挂载的研发服务。Hub 提供用户、权限、模板目录与项目绑定。 */
import { assignment } from './assignment.ts'
import { stageRole, workflow } from './workflow.ts'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Access, Action, Dashboard, Entry, Run, endpointPath, maxBody, versionHeader, wireVersion } from './protocol.ts'
import { GitLab, type Project } from './gitlab.ts'
import { Fault, headers, readJson } from './transport.ts'

export { intranetHub, type IntranetOptions } from './intranet.ts'
export { endpointPath, Fault }
export type { Access, Action, Entry, Run } from './protocol.ts'
export type { Project } from './gitlab.ts'

/** 所有方法在 Hub 内执行。配置保存必须复用 Hub 权限事务和 compare-and-swap。 */
export interface Hub {
  access(request: Request): Promise<Access | undefined>
  catalog(access: Access): Promise<Entry[]>
  capabilities(access: Access): Promise<Dashboard['capabilities']>
  save(access: Access, entry: Entry): Promise<void>
  project(access: Access, id: string): Promise<Project | undefined>
  dispatch(access: Access, project: string,
    task: { request: string; role: string; roleVersion: string; task: string }, signal: AbortSignal): Promise<string>
}

function checkReviewer(access: Access, author?: { username: string }) {
  if (!access.jiraUser) return
  if (!author) throw new Fault('platform', 502)
  if (author.username.toLowerCase() === access.user.toLowerCase()) throw new Fault('self_review', 403)
}

function forbid(): never { throw new Fault('permission', 403) }
function conflict(): never { throw new Fault('conflict', 409) }
function invalid(): never { throw new Fault('invalid', 400) }
function append(run: Run, actor: string, op: string, note?: string): void {
  run.history.push({ by: actor, at: new Date().toISOString(), op, note })
}

function validatePublication(entry: Entry, catalog: Entry[], capabilities: Dashboard['capabilities']): void {
  if (!entry.published) return
  if (entry.kind === 'role' && entry.capabilities.some(id => !capabilities.some(capability => capability.id === id)))
    throw new Fault('references', 422)
  if (entry.kind !== 'team') return
  const scenario = catalog.find(row => row.kind === 'scenario' && row.id === entry.scenario && row.published)
  if (!scenario || scenario.kind !== 'scenario' || (scenario.mode === 'feature' && !entry.specRole) ||
    (scenario.mode !== 'review' && !entry.implementRole) ||
    [entry.specRole, entry.implementRole, entry.reviewRole].some(id => id && !catalog.some(
      role => role.kind === 'role' && role.id === id && role.published,
    ))) throw new Fault('references', 422)
}

class Runs {
  readonly #db: DatabaseSync
  constructor(file: string) {
    this.#db = new DatabaseSync(file)
    this.#db.exec(`PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS nova_dev_runs_v1(
        id TEXT PRIMARY KEY, project TEXT NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL,
        revision INTEGER NOT NULL, document TEXT NOT NULL, UNIQUE(project, actor, request)
      );
      CREATE INDEX IF NOT EXISTS nova_dev_runs_project_v1 ON nova_dev_runs_v1(project);`)
  }

  close() { this.#db.close() }

  #decode(row: Record<string, unknown> | undefined) {
    return row ? Run.parse(JSON.parse(z.string().parse(row.document))) : undefined
  }

  get(id: string) {
    return this.#decode(this.#db.prepare('SELECT document FROM nova_dev_runs_v1 WHERE id=?').get(id))
  }

  list(project: string) {
    return this.#db.prepare("SELECT document FROM nova_dev_runs_v1 WHERE project=? ORDER BY json_extract(document, '$.history[#-1].at') DESC, rowid DESC LIMIT 50")
      .all(project).flatMap(row => this.#decode(row) ?? [])
  }

  byRequest(input: Extract<Action, { op: 'start' }>, user: string) {
    return this.#decode(this.#db.prepare('SELECT document FROM nova_dev_runs_v1 WHERE project=? AND actor=? AND request=?')
      .get(input.project, user, input.request))
  }

  insert(run: Run) {
    this.#db.prepare('INSERT INTO nova_dev_runs_v1 VALUES(?,?,?,?,?,?) ON CONFLICT(project, actor, request) DO NOTHING')
      .run(run.id, run.project, run.creator, run.request, run.revision, JSON.stringify(run))
  }

  update(run: Run, before: number) {
    run.revision = before + 1
    const result = this.#db.prepare('UPDATE nova_dev_runs_v1 SET revision=?, document=? WHERE id=? AND revision=?')
      .run(run.revision, JSON.stringify(run), run.id, before)
    if (result.changes !== 1) conflict()
    return run
  }
}

/** 挂载到 Hub 的 HTTP handler。调用方结束接入时在请求排空后调用 close。 */
export function createWorkbench(options: { file: string; hub: Hub }) {
  const { hub } = options
  const runs = new Runs(options.file)

  async function start(access: Access, input: Extract<Action, { op: 'start' }>, git: GitLab) {
    const previous = runs.byRequest(input, access.user)
    if (previous) {
      if (previous.team.id !== input.team || previous.title !== input.title || previous.issue !== input.issue ||
        (previous.scenario.mode === 'review' && previous.mr !== input.mr)) conflict()
      return previous
    }
    const catalog = z.array(Entry).parse(await hub.catalog(access))
    const team = catalog.find(row => row.id === input.team && row.published && row.kind === 'team')
    if (!team || team.kind !== 'team') throw new Fault('references', 422)
    validatePublication(team, catalog, [])
    const scenario = catalog.find(row => row.kind === 'scenario' && row.id === team.scenario && row.published)
    if (!scenario || scenario.kind !== 'scenario') throw new Fault('references', 422)
    const mr = scenario.mode === 'review' ? input.mr : undefined
    if (scenario.mode === 'review' ? !mr : input.mr !== undefined) invalid()
    const head = mr ? await git.mr(mr) : undefined
    if (head && head.state !== 'opened') conflict()
    const run: Run = {
      id: randomUUID(), request: input.request, revision: 1, creator: access.user,
      project: input.project, title: input.title, issue: input.issue, base: await git.base(),
      team, scenario, phase: workflow(scenario.mode)[0],
      binding: git.binding,
      roleRevisions: Object.fromEntries(catalog.filter(entry => entry.kind === 'role' && entry.published &&
        [team.specRole, team.implementRole, team.reviewRole].includes(entry.id)).map(role => [role.id, role.revision])),
      mr, head: head?.sha, history: [],
    }
    append(run, access.user, 'start')
    runs.insert(Run.parse(run))
    const saved = runs.byRequest(input, access.user)
    if (!saved || saved.team.id !== run.team.id || saved.title !== run.title || saved.issue !== run.issue ||
      (run.scenario.mode === 'review' && saved.mr !== run.mr)) conflict()
    return saved
  }

  async function mutate(access: Access, input: Exclude<Action, { op: 'save' }>, signal: AbortSignal) {
    const run = input.op === 'start' ? undefined : runs.get(input.id)
    const projectId = input.op === 'start' ? input.project : run?.project
    if (!projectId) throw new Fault('missing', 404)
    const rights = access.projects.find(item => item.id === projectId)
    if (!rights) forbid()
    if (input.op === 'start' ? !rights.develop : !rights.develop && !rights.approve && !rights.review) forbid()
    const project = await hub.project(access, projectId)
    if (!project) throw new Fault('configuration', 503)
    const git = new GitLab(project, signal)
    if (input.op === 'start') return start(access, input, git)
    if (!run) throw new Fault('missing', 404)
    const current = run
    if (current.revision !== input.revision || current.phase === 'done' || current.phase === 'cancelled') conflict()
    if (current.binding && (current.binding.gitlabProject !== project.gitlabProject ||
      current.binding.branch !== project.branch || current.binding.profile !== project.profile ||
      current.binding.junit !== (project.junit === true)))
      throw new Fault('project_changed', 409)
    const { phase } = current
    switch (input.op) {
      case 'dispatch': {
        const selected = stageRole(current.team, phase)
        if (!selected || (phase === 'review' ? !rights.review : !rights.develop)) forbid()
        if (phase === 'review' && current.implementationBy === access.user) forbid()
        if (current.dispatch?.link) return current
        if (phase === 'review' && current.mr) {
          const mr = await git.mr(current.mr)
          if (mr.state !== 'opened' || mr.sha !== current.head) throw new Fault('head_changed', 409)
          checkReviewer(access, mr.author)
        }
        const catalog = z.array(Entry).parse(await hub.catalog(access))
        const active = catalog.find(entry => entry.kind === 'role' && entry.id === selected && entry.published &&
          entry.revision === current.roleRevisions[selected])
        if (!active || active.kind !== 'role' || !active.runtimeVersion ||
          (current.dispatch && current.dispatch.roleVersion !== active.runtimeVersion)) throw new Fault('role_changed', 409)
        if (current.dispatch && current.dispatch.actor !== access.user) forbid()
        validatePublication(active, catalog, await hub.capabilities(access))
        if (!current.dispatch) {
          current.dispatch = {
            request: randomUUID(), actor: access.user, role: selected,
            roleVersion: active.runtimeVersion, task: assignment(current, active),
          }
          append(current, access.user, 'dispatch_pending')
          runs.update(current, input.revision)
        }
        const pending = current.dispatch
        let link: string
        try {
          link = z.url({ protocol: /^https$/ }).parse(await hub.dispatch(access, projectId, pending, signal))
        } catch (error) {
          if (error instanceof Fault) throw error
          throw new Fault('dispatch_unknown', 502)
        }
        current.dispatch = { ...pending, link }
        append(current, access.user, 'dispatch', link)
        return runs.update(current, current.revision)
      }
      case 'inspect': {
        if (!rights.approve) forbid()
        if (phase !== 'spec') conflict()
        const result = await git.specification(input.spec)
        return { ...current, artifact: { ...input.spec, acceptance: result.headings } }
      }
      case 'spec': {
        if (!rights.approve) forbid()
        if (phase !== 'spec') conflict()
        const { headings } = await git.specification(input.artifact)
        if (headings.length !== input.artifact.acceptance.length ||
          headings.some(title => !input.artifact.acceptance.includes(title))) throw new Fault('spec_invalid', 422)
        current.artifact = input.artifact
        current.specBy = access.user
        current.phase = 'implement'
        break
      }
      case 'implementation': {
        if (!rights.develop) forbid()
        if (phase !== 'implement') conflict()
        const mr = await git.mr(input.mr)
        if (mr.state !== 'opened' || mr.sha === current.base) conflict()
        await git.implementation({ ...current, red: input.red, coverage: input.coverage }, mr)
        current.mr = input.mr
        current.head = mr.sha
        current.red = input.red
        current.coverage = input.coverage
        current.implementationBy = access.user
        current.phase = 'review'
        break
      }
      case 'review': {
        if (!rights.review || current.implementationBy === access.user) forbid()
        if (phase !== 'review' || !current.mr) conflict()
        const mr = await git.mr(current.mr)
        if (mr.state !== 'opened' || mr.sha !== current.head) throw new Fault('head_changed', 409)
        checkReviewer(access, mr.author)
        await git.pipeline(mr)
        current.reviewBy = access.user
        current.reviewNote = input.note
        current.phase = 'merge'
        break
      }
      case 'complete': {
        if (!rights.approve) forbid()
        if (phase !== 'merge' || !current.mr) conflict()
        const mr = await git.mr(current.mr)
        if (current.head !== mr.sha) throw new Fault('head_changed', 409)
        const merged = mr.squash_commit_sha ?? mr.merge_commit_sha
        if (mr.state !== 'merged' || !merged) throw new Fault('not_merged', 422)
        await git.pipeline(mr)
        current.merged = merged
        current.phase = 'done'
        break
      }
      case 'reopen': {
        if (!rights.review && !rights.approve) forbid()
        if (phase !== 'merge' && phase !== 'review' && phase !== 'implement') conflict()
        current.reviewBy = undefined
        current.reviewNote = undefined
        if (current.scenario.mode === 'review' && current.mr) {
          const mr = await git.mr(current.mr)
          if (mr.state !== 'opened') conflict()
          current.head = mr.sha
          current.phase = 'review'
        } else {
          current.head = undefined
          current.red = undefined
          current.coverage = undefined
          current.implementationBy = undefined
          current.phase = current.scenario.mode === 'feature' && rights.approve ? 'spec' : 'implement'
          if (current.phase === 'spec') current.specBy = undefined
        }
        break
      }
      case 'cancel':
        if (!rights.approve && access.user !== current.creator) forbid()
        current.phase = 'cancelled'
        break
    }
    if (current.dispatch && !current.dispatch.link) throw new Fault('dispatch_unknown', 409)
    current.dispatch = undefined
    append(current, access.user, input.op, 'note' in input ? input.note : undefined)
    return runs.update(current, input.revision)
  }

  const fetchRequest = async (request: Request): Promise<Response> => {
    const responseHeaders = { ...headers, [versionHeader]: wireVersion }
    try {
      if (request.headers.get(versionHeader) !== wireVersion) throw new Fault('version', 426)
      const caller = await hub.access(request)
      if (!caller) throw new Fault('identity', 401)
      const access = Access.parse(caller)
      if (request.method === 'GET') {
        const [catalog, capabilities] = await Promise.all([hub.catalog(access), hub.capabilities(access)])
        const visible = access.projects.flatMap(project => runs.list(project.id).filter(run =>
          !project.gitlabProject || !run.binding || project.gitlabProject === run.binding.gitlabProject))
          .sort((a, b) => (b.history.at(-1)?.at ?? '').localeCompare(a.history.at(-1)?.at ?? ''))
          .slice(0, 50)
        return Response.json(Dashboard.parse({ access, catalog, capabilities, runs: visible }), { headers: responseHeaders })
      }
      if (request.method !== 'POST') throw new Fault('method', 405)
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') invalid()
      const input = Action.parse(await readJson(request, maxBody))
      if (input.op === 'save') {
        if (!access.configure) forbid()
        validatePublication(input.entry, z.array(Entry).parse(await hub.catalog(access)), await hub.capabilities(access))
        await hub.save(access, input.entry)
        return Response.json({ saved: true }, { headers: responseHeaders })
      }
      const result = await mutate(access, input, request.signal)
      if (input.op === 'inspect') return Response.json({ preview: result.artifact }, { headers: responseHeaders })
      return Response.json({ run: result }, { headers: responseHeaders })
    } catch (error) {
      const fault = error instanceof Fault ? error : error instanceof z.ZodError ? new Fault('invalid', 400) : new Fault('internal', 500)
      return Response.json({ error: fault.code }, { status: fault.status, headers: responseHeaders })
    }
  }
  return { fetch: fetchRequest, close: () => runs.close() }
}
