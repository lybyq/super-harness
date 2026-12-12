/** 从固定内网 GitLab 项目查询规格、MR 和 CI 证据，凭据留在 Hub 进程。 */
import { z } from 'zod'
import { Commit, maxBody, type Run } from './protocol.ts'
import { Fault, readJson } from './transport.ts'

const MergeRequest = z.object({
  author: z.object({ username: z.string().min(1) }).optional(),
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
  /** Published system profile reference, including its revision. */
  profile?: string
  /** Require GitLab pipeline test reports for both failing and passing cases. */
  junit?: boolean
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

  get binding() {
    const { gitlabProject, branch, profile, junit } = this.project
    return { gitlabProject, branch, profile, junit: junit === true }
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

  async specification(spec: Omit<NonNullable<Run['artifact']>, 'acceptance'>, ref = spec.commit) {
    const root = 'openspec/changes/' + spec.change + '/'
    const paths = ['proposal.md', 'design.md', 'tasks.md', 'specs/' + spec.capability + '/spec.md']
    const rows = await Promise.all(paths.map(file => this.#get(
      'repository/files/' + encodeURIComponent(root + file) + '?ref=' + encodeURIComponent(ref),
      z.object({ blob_id: Commit, content: z.string(), encoding: z.literal('base64') }),
    )))
    const specFile = rows[3]
    if (!specFile) throw new Fault('spec_invalid', 422)
    const delta = Buffer.from(specFile.content, 'base64').toString('utf8')
    const headings: string[] = []
    let fence = ''
    for (const line of delta.split(/\r?\n/)) {
      if (fence) {
        const closing = line.trim()
        if (closing.startsWith(fence) && new Set(closing).size === 1) fence = ''
        continue
      }
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
      const title = /^####[ \t]+Scenario:[ \t]+(.+)$/.exec(line)?.[1]?.trim()
      if (title) headings.push(title)
    }
    if (rows.some(row => !Buffer.from(row.content, 'base64').toString('utf8').trim()) ||
      !headings.length || new Set(headings).size !== headings.length ||
      headings.length > 24 || headings.some(title => title.length > 160)) throw new Fault('spec_invalid', 422)
    return { fingerprint: rows.map(row => row.blob_id).join(':'), headings }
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
    if (run.binding?.junit ?? this.project.junit) {
      const pipeline = mr.head_pipeline
      if (!pipeline) throw new Fault('pipeline', 422)
      const [failed, passed] = await Promise.all([this.cases(red.pipeline.id), this.cases(pipeline.id)])
      const names = run.coverage.map(item => item.test)
      if (!names.every(name => passed.get(name) === 'success') ||
        !names.some(name => failed.get(name) === 'failed')) throw new Fault('test_report', 422)
    }
    if (run.artifact) {
      const approved = await this.specification(run.artifact)
      if (approved.fingerprint !== (await this.specification(run.artifact, mr.sha)).fingerprint) throw new Fault('spec_changed', 409)
    }
  }

  private async cases(pipeline: number) {
    const test = z.object({ name: z.string(), status: z.string() })
    const schema = z.object({ test_suites: z.array(z.object({ test_cases: z.array(test) })) })
    const report = await this.#get('pipelines/' + pipeline + '/test_report', schema)
    const results = new Map<string, string>()
    for (const suite of report.test_suites) {
      for (const item of suite.test_cases) {
        results.set(item.name, results.has(item.name) ? 'ambiguous' : item.status)
      }
    }
    return results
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
