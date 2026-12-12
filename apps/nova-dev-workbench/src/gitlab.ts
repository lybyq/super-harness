/** 从固定内网 GitLab 项目查询规格、MR 和 CI 证据，凭据留在 Hub 进程。 */
import { z } from 'zod'
import { Commit, maxBody, type Run } from './protocol.ts'
import { Fault, readJson } from './transport.ts'

const MergeRequest = z.object({
  sha: Commit, target_branch: z.string(), state: z.enum(['opened', 'closed', 'merged', 'locked']),
  source_project_id: z.number(), target_project_id: z.number(),
  merge_commit_sha: Commit.nullable().optional(), squash_commit_sha: Commit.nullable().optional(),
  head_pipeline: z.object({ id: z.number(), sha: Commit, status: z.string() }).nullable().optional(),
})
const Job = z.object({
  id: z.number(), name: z.string(), status: z.string(), failure_reason: z.string().optional(),
  commit: z.object({ id: Commit }), pipeline: z.object({ id: z.number() }),
})

/** 项目绑定由 Hub 管理员提供，访问地址与凭据不接受桌面参数。 */
export interface Project {
  gitlabApi: string
  token: string
  gitlabProject: number
  branch: string
  requiredJobs: readonly string[]
}

/** 验证 GitLab 证据。地址、项目和分支来自后台，所有外部读取均有限时。 */
export class GitLab {
  readonly #base: URL
  constructor(private readonly project: Project, private readonly signal: AbortSignal) {
    this.#base = new URL(project.gitlabApi)
    if (this.#base.protocol !== 'https:' || this.#base.username || this.#base.password || this.#base.search ||
      this.#base.hash || !Number.isSafeInteger(project.gitlabProject) || project.gitlabProject <= 0 ||
      !project.branch || !project.requiredJobs.length) throw new Fault('configuration', 503)
    this.#base.pathname = this.#base.pathname.replace(/\/$/, '') + '/projects/' + project.gitlabProject + '/'
  }

  async #get<T>(path: string, schema: z.ZodType<T>) {
    try {
      const response = await fetch(new URL(path, this.#base), {
        headers: { 'PRIVATE-TOKEN': this.project.token }, redirect: 'error',
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(10000)]),
      })
      if (response.status === 404) throw new Fault('evidence', 422)
      if (!response.ok) throw new Fault('platform', 502)
      return schema.parse(await readJson(response, maxBody * 4))
    } catch (error) {
      if (error instanceof Fault) throw error
      throw new Fault('platform', 502)
    }
  }

  async base() {
    return (await this.#get('repository/commits/' + encodeURIComponent(this.project.branch), z.object({ id: Commit }))).id
  }

  async mr(iid: number) {
    const value = await this.#get('merge_requests/' + iid, MergeRequest)
    if (value.target_branch !== this.project.branch || value.source_project_id !== this.project.gitlabProject ||
      value.target_project_id !== this.project.gitlabProject) throw new Fault('evidence', 422)
    return value
  }

  async specification(spec: NonNullable<Run['artifact']>, ref = spec.commit) {
    const root = 'openspec/changes/' + spec.change + '/'
    const paths = ['proposal.md', 'design.md', 'tasks.md', 'specs/' + spec.capability + '/spec.md']
    const rows = await Promise.all(paths.map(file => this.#get(
      'repository/files/' + encodeURIComponent(root + file) + '?ref=' + encodeURIComponent(ref),
      z.object({ blob_id: Commit, content: z.string(), encoding: z.literal('base64') }),
    )))
    const delta = Buffer.from(rows[3]!.content, 'base64').toString('utf8')
    const headings = new Set(Array.from(delta.matchAll(/^#### Scenario:\s+([^\r\n]+)$/gm), match => match[1]?.trim()))
    if (rows.some(row => !Buffer.from(row.content, 'base64').toString('utf8').trim()) ||
      spec.acceptance.some(item => !headings.has(item))) throw new Fault('evidence', 422)
    return rows.map(row => row.blob_id).join(':')
  }

  async implementation(run: Run, mr: Awaited<ReturnType<GitLab['mr']>>) {
    if (!run.red || !run.coverage) throw new Fault('evidence', 422)
    const named = run.coverage.map(item => item.scenario)
    if (new Set(named).size !== named.length || (run.artifact &&
      (named.length !== run.artifact.acceptance.length || run.artifact.acceptance.some(name => !named.includes(name)))))
      throw new Fault('coverage', 422)
    const ids = [...new Set(run.coverage.map(item => item.job))]
    const [red, ...green] = await Promise.all([run.red.job, ...ids].map(id => this.#get('jobs/' + id, Job)))
    if (!red || red.status !== 'failed' || red.failure_reason !== 'script_failure' || red.commit.id === mr.sha ||
      !green.some(job => job.name === red.name && job.id > red.id) ||
      green.some(job => job.status !== 'success' || job.commit.id !== mr.sha || job.pipeline.id !== mr.head_pipeline?.id))
      throw new Fault('evidence', 422)
    const params = new URLSearchParams()
    params.append('refs[]', red.commit.id)
    params.append('refs[]', mr.sha)
    const ancestor = await this.#get('repository/merge_base?' + params, z.object({ id: Commit }))
    if (ancestor.id !== red.commit.id) throw new Fault('evidence', 422)
    if (run.artifact) {
      const approved = await this.specification(run.artifact)
      if (approved !== await this.specification(run.artifact, mr.sha)) throw new Fault('spec_changed', 409)
    }
  }

  async pipeline(mr: Awaited<ReturnType<GitLab['mr']>>) {
    const pipeline = mr.head_pipeline
    if (!pipeline || pipeline.sha !== mr.sha || pipeline.status !== 'success') throw new Fault('pipeline', 422)
    const found = new Set<string>()
    const jobs = z.array(z.object({ name: z.string(), status: z.string() }))
    for (let page = 1; page <= 20; page++) {
      const rows = await this.#get('pipelines/' + pipeline.id + '/jobs?per_page=100&include_retried=false&page=' + page, jobs)
      for (const job of rows) if (job.status === 'success') found.add(job.name)
      if (this.project.requiredJobs.every(name => found.has(name))) return
      if (rows.length < 100) break
    }
    throw new Fault('pipeline', 422)
  }
}
