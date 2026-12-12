import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkbench, intranetHub, Fault, type Entry, type Hub, type Run } from '../src/hub.ts'
import { endpointPath, versionHeader, wireVersion } from '../src/protocol.ts'
import { dispatchToSuperAgent } from '../src/superagent-bridge.ts'

const base = '1'.repeat(40)
const red = '2'.repeat(40)
const head = '3'.repeat(40)
const newer = '4'.repeat(40)
const merge = '5'.repeat(40)
const target = 'https://hub.internal' + endpointPath
const catalog = (): Entry[] => [
  { kind: 'role', id: 'analysis', name: '规格', published: true, revision: 1, capabilities: ['openspec'], instructions: '写规格', runtimeVersion: '1.0.0' },
  { kind: 'role', id: 'build', name: '实现', published: true, revision: 1, capabilities: [], instructions: 'TDD', runtimeVersion: '1.0.0' },
  { kind: 'role', id: 'inspect', name: '评审', published: true, revision: 1, capabilities: [], instructions: '核对 MR', runtimeVersion: '1.0.0' },
  { kind: 'scenario', id: 'feature', name: '功能开发', published: true, revision: 1, mode: 'feature', instructions: '实施示例需求' },
  { kind: 'team', id: 'delivery', name: '交付团队', published: true, revision: 1, scenario: 'feature', specRole: 'analysis', implementRole: 'build', reviewRole: 'inspect' },
]
const file = () => join(mkdtempSync(join(tmpdir(), 'nova-dev-')), 'runs.sqlite')
const spec = { change: 'deliver', capability: 'workbench', commit: base, acceptance: ['重复事件只建一单'] }
const rights = (user: string) => [{ id: 'nova', name: 'Nova', develop: user === 'dev', approve: user === 'admin', review: user !== 'guest' }]

function setup() {
  let reported = 'dedup'
  let delta = '#### Scenario: 重复事件只建一单\r\n'
  let sha = head
  let merged = false
  let shouldFail = true
  const entries = catalog()
  const calls: string[] = []
  const stored = new Set<string>()
  const dispatch = vi.fn<Hub['dispatch']>(async (_access, _project, input) => {
    stored.add(input.request)
    if (shouldFail) { shouldFail = false; throw new Error('response lost') }
    return 'https://work.internal/nova-center?trigger=' + input.request
  })
  const hub: Hub = {
    async access(request) {
      const user = request.headers.get('authorization')?.replace('Bearer ', '')
      if (!user) return undefined
      return { user, configure: user === 'admin', projects: user === 'outsider' ? [] : rights(user) }
    },
    async catalog() { return entries },
    async capabilities() { return [{ id: 'openspec', name: 'OpenSpec' }] },
    async save(_access, entry) {
      const index = entries.findIndex(row => row.id === entry.id && row.kind === entry.kind)
      if ((entries[index]?.revision ?? 0) !== entry.revision) throw new Fault('conflict', 409)
      const row = { ...entry, revision: entry.revision + 1 }
      if (index < 0) entries.push(row)
      else entries[index] = row
    },
    async project() { return { gitlabApi: 'https://git.internal/api/v4', gitlabProject: 5, branch: 'main', requiredJobs: ['unit'], token: 'project-token' } },
    dispatch,
  }
  vi.stubGlobal('fetch', vi.fn(async (input: URL, init: RequestInit) => {
    expect(init.headers).toEqual({ 'PRIVATE-TOKEN': 'project-token' })
    expect(input.origin).toBe('https://git.internal')
    const path = input.pathname.replace('/api/v4/projects/5/', '')
    calls.push(path)
    if (path.startsWith('repository/commits/')) return Response.json({ id: base })
    if (path.startsWith('repository/files/'))
      return Response.json({ blob_id: base, content: Buffer.from(delta).toString('base64'), encoding: 'base64' })
    if (path === 'repository/merge_base') return Response.json({ id: red })
    if (path === 'merge_requests/24') return Response.json({
      author: { username: 'dev' }, sha, target_branch: 'main', state: merged ? 'merged' : 'opened', source_project_id: 5, target_project_id: 5,
      merge_commit_sha: merged ? merge : null, head_pipeline: { id: 9, sha, status: 'success' },
    })
    if (path === 'jobs/1') return Response.json({ id: 1, name: 'unit', status: 'failed', failure_reason: 'script_failure', commit: { id: red }, pipeline: { id: 8 } })
    if (path === 'jobs/2') return Response.json({ id: 2, name: 'unit', status: 'success', commit: { id: sha }, pipeline: { id: 9 } })
    if (path === 'pipelines/8/test_report' || path === 'pipelines/9/test_report')
      return Response.json({ test_suites: [{ test_cases: [{ name: reported, status: path.includes('/8/') ? 'failed' : 'success' }] }] })
    if (path === 'pipelines/9/jobs') return Response.json([{ name: 'unit', status: 'success' }])
    return new Response(null, { status: 404 })
  }))
  return { hub, dispatch, stored, calls, report: (name: string) => { reported = name },
    changeSpec: (text: string) => { delta = text }, setHead: () => { sha = newer }, merge: () => { merged = true } }
}
const request = (user: string, body?: object) => new Request(target, {
  method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + user, [versionHeader]: wireVersion, 'content-type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
})
const create = () => ({ op: 'start', project: 'nova', team: 'delivery', request: randomUUID(), title: '回调去重', issue: 'NOVA-24' })
const payload = (op: string, run: Run, fields: object = {}) => ({ op, id: run.id, revision: run.revision, ...fields })
async function runOf(response: Response): Promise<Run> {
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body.run
}

afterEach(() => vi.unstubAllGlobals())

describe('研发工作台', () => {
  it('把角色配置写入 Hub，拒绝无权限、版本冲突以及不存在的发布引用', async () => {
    const fixture = setup()
    const service = createWorkbench({ file: file(), hub: fixture.hub })
    try {
      const entry = catalog()[0]!
      const save = { op: 'save', entry: { ...entry, name: '规格分析' } }
      expect((await service.fetch(request('guest', save))).status).toBe(403)
      expect((await service.fetch(request('admin', save))).status).toBe(200)
      expect((await service.fetch(request('admin', save))).status).toBe(409)
      const invalid = { ...catalog()[4], specRole: 'unpublished' }
      expect((await service.fetch(request('admin', { op: 'save', entry: invalid }))).status).toBe(422)
      const dashboard = await (await service.fetch(request('dev'))).json()
      expect(dashboard.catalog[0]).toMatchObject({ name: '规格分析', revision: 2 })
    } finally { service.close() }
  })

  it('以可核验的规格、测试、MR 交付，并在服务重启后保留工作单', async () => {
    const fixture = setup()
    const database = file()
    let service = createWorkbench({ file: database, hub: fixture.hub })
    try {
      const start = create()
      const opened = await runOf(await service.fetch(request('dev', start)))
      expect(await runOf(await service.fetch(request('dev', start)))).toEqual(opened)
      expect((await service.fetch(request('outsider', payload('spec', opened, { artifact: spec })))).status).toBe(403)
      expect((await service.fetch(request('dev', payload('dispatch', opened)))).status).toBe(502)
      const snapshot = await (await service.fetch(request('dev'))).json()
      const pending = snapshot.runs[0]
      const sent = await runOf(await service.fetch(request('dev', payload('dispatch', pending))))
      expect(fixture.stored.size).toBe(1)
      expect(sent.dispatch?.link).toContain(pending.dispatch.request)
      expect(fixture.dispatch.mock.calls[0]?.[2]).toMatchObject({ role: 'analysis', roleVersion: '1.0.0' })
      const approved = await runOf(await service.fetch(request('admin', payload('spec', sent, { artifact: spec }))))
      expect(approved.phase).toBe('implement')
      const evidence = { mr: 24, red: { job: 1, reason: '重复事件产生两条记录' },
        coverage: [{ scenario: spec.acceptance[0], test: 'dedup.spec.ts', job: 2 }] }
      const submitted = await runOf(await service.fetch(request('dev', payload('implementation', approved, evidence))))
      expect(submitted.phase).toBe('review')
      expect((await service.fetch(request('dev', payload('review', submitted, { note: '自审' })))).status).toBe(403)
      const reviewed = await runOf(await service.fetch(request('reviewer', payload('review', submitted, { note: '核对规格和测试通过' }))))
      expect((await service.fetch(request('admin', payload('complete', reviewed)))).status).toBe(422)
      fixture.setHead()
      expect(await (await service.fetch(request('admin', payload('complete', reviewed)))).json()).toEqual({ error: 'head_changed' })
      const reopened = await runOf(await service.fetch(request('reviewer', payload('reopen', reviewed, { note: '追加提交' }))))
      const resubmitted = await runOf(await service.fetch(request('dev', payload('implementation', reopened, evidence))))
      const latest = await runOf(await service.fetch(request('reviewer', payload('review', resubmitted, { note: '新提交通过' }))))
      fixture.merge()
      const finished = await runOf(await service.fetch(request('admin', payload('complete', latest))))
      expect(finished).toMatchObject({ phase: 'done', merged: merge, head: newer })
      expect(fixture.calls).toContain('repository/merge_base')
      service.close()
      service = createWorkbench({ file: database, hub: fixture.hub })
      expect((await (await service.fetch(request('admin'))).json()).runs[0]).toEqual(finished)
      expect((await (await service.fetch(request('outsider'))).json()).runs).toEqual([])
    } finally { service.close() }
  })

  it('按服务器账号和项目交集授权，撤销后拒绝旧请求，接入登录后停用名单令牌', async () => {
    const { hub } = setup()
    const token = randomUUID()
    const member = {
      gitlab: { user: 'dev' }, jira: { user: 'jira-dev' },
      tokenSha256: createHash('sha256').update(token).digest('hex'),
      projects: ['nova', 'hidden'].map(id => ({ id, develop: true, approve: false, review: true })),
    }
    const git = { gitlabApi: 'https://git.internal/api/v4', token: 'project-token', gitlabProject: 5, branch: 'main', requiredJobs: ['unit'] }
    const project = { id: 'nova', name: 'Nova', git, center: 'https://work.internal/nova-center', proxyToken: 'proxy' }
    const listed = [project]
    const options = { ...hub, members: async () => [member], projects: async () => listed }
    const adapter = intranetHub(options)
    const service = createWorkbench({ file: ':memory:', hub: adapter })
    try {
      expect((await service.fetch(request('dev'))).status).toBe(401)
      const dashboard = await (await service.fetch(request(token))).json()
      expect(dashboard.access).toMatchObject({ user: 'dev', jiraUser: 'jira-dev', projects: [{ id: 'nova', gitlabProject: 5 }] })
      expect(JSON.stringify(dashboard)).not.toContain(member.tokenSha256)
      expect((await service.fetch(request(token, { ...create(), project: 'hidden' }))).status).toBe(403)
      const run = await runOf(await service.fetch(request(token, create())))
      expect(run.creator).toBe('dev')
      const loggedIn = intranetHub({ ...options, authenticate: async () => ({ source: 'jira', user: 'jira-dev' }) })
      expect(await loggedIn.access(request('login'))).toEqual(dashboard.access)
      const denied = intranetHub({ ...options, authenticate: async () => undefined })
      expect(await denied.access(request(token))).toBeUndefined()
      const duplicate = intranetHub({ ...options, members: async () => [member, member] })
      await expect(duplicate.access(request(token))).rejects.toMatchObject({ code: 'configuration' })
      listed.length = 0
      expect((await service.fetch(request(token, payload('dispatch', run)))).status).toBe(403)
      expect((await (await service.fetch(request(token))).json()).runs).toEqual([])
    } finally { service.close() }
  })

  it('预览排除代码示例，审批拒绝遗漏、重复和预览后变化的场景', async () => {
    const fixture = setup()
    const service = createWorkbench({ file: ':memory:', hub: fixture.hub })
    try {
      const run = await runOf(await service.fetch(request('dev', create())))
      const { acceptance, ...fields } = spec
      const preview = payload('inspect', run, { spec: fields })
      expect((await service.fetch(request('dev', preview))).status).toBe(403)
      fixture.changeSpec(['~~~', '#### Scenario: 示例', '~~~', '#### Scenario: 重复事件只建一单'].join('\n'))
      expect(await (await service.fetch(request('admin', preview))).json()).toEqual({ preview: spec })
      expect((await (await service.fetch(request('dev'))).json()).runs).toEqual([run])
      for (const title of ['补发通知', acceptance[0]]) {
        fixture.changeSpec('#### Scenario: 重复事件只建一单\n#### Scenario: ' + title)
        const response = await service.fetch(request('admin', payload('spec', run, { artifact: spec })))
        expect(await response.json()).toEqual({ error: 'spec_invalid' })
      }
    } finally { service.close() }
  })

  it('核对红绿流水线中的实际用例，评审派单包含场景、画像和测试证据', async () => {
    const fixture = setup()
    const project = await fixture.hub.project({ user: 'dev', configure: false, projects: [] }, 'nova')
    if (!project) throw new Error('Missing fixture')
    fixture.hub.project = async () => ({ ...project, junit: true, profile: 'orders@3' })
    const service = createWorkbench({ file: ':memory:', hub: fixture.hub })
    try {
      const run = await runOf(await service.fetch(request('dev', create())))
      const approved = await runOf(await service.fetch(request('admin', payload('spec', run, { artifact: spec }))))
      const submit = payload('implementation', approved, {
        mr: 24, red: { job: 1, reason: 'reproduced' },
        coverage: [{ scenario: spec.acceptance[0], test: 'dedup', job: 2 }],
      })
      fixture.report('wrong')
      expect(await (await service.fetch(request('dev', submit))).json()).toEqual({ error: 'test_report' })
      fixture.report('dedup')
      const review = await runOf(await service.fetch(request('dev', submit)))
      expect((await service.fetch(request('dev', payload('dispatch', review)))).status).toBe(403)
      expect((await service.fetch(request('reviewer', payload('dispatch', review)))).status).toBe(502)
      const task = fixture.dispatch.mock.calls[0]?.[2].task
      for (const phrase of ['orders@3', 'gstack', '重复事件只建一单', 'dedup', '核对 MR', 'reproduced'])
        expect(task).toContain(phrase)
      fixture.hub.project = async () => ({ ...project, gitlabProject: 72 })
      const pending = (await (await service.fetch(request('dev'))).json()).runs[0]
      expect((await service.fetch(request('reviewer', payload('dispatch', pending)))).status).toBe(409)
      expect(fixture.dispatch).toHaveBeenCalledTimes(1)
    } finally { service.close() }
  })

  it('单独评审 MR 时阻止 GitLab 作者自行派单和签字', async () => {
    const fixture = setup()
    const hub = fixture.hub
    hub.access = async () => ({ user: 'dev', jiraUser: 'dev-jira', configure: false, projects: rights('dev') })
    hub.catalog = async () => catalog().map(row => row.kind === 'scenario' ? { ...row, mode: 'review' } : row)
    const service = createWorkbench({ file: ':memory:', hub })
    try {
      const run = await runOf(await service.fetch(request('dev', { ...create(), mr: 24 })))
      for (const action of [payload('dispatch', run), payload('review', run, { note: 'ok' })])
        expect(await (await service.fetch(request('dev', action))).json()).toEqual({ error: 'self_review' })
      expect(fixture.dispatch).not.toHaveBeenCalled()
    } finally { service.close() }
  })

  it('通过项目工作台发送固定角色版本，并返回触发详情链接', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: URL, options: RequestInit) => {
      expect(url.pathname).toBe('/nova-center')
      expect(options.headers).toMatchObject({ 'x-nova-user': 'dev', origin: 'https://work.internal' })
      expect(JSON.parse(String(options.body))).toMatchObject({ role: 'analysis', roleVersion: '1.0.0' })
      return Response.json({ trigger: 'id/test' })
    }))
    expect(await dispatchToSuperAgent('https://work.internal/nova-center', 'a'.repeat(32), 'dev',
      { request: randomUUID(), role: 'analysis', roleVersion: '1.0.0', task: 'Write specification' },
      new AbortController().signal)).toBe('https://work.internal/nova-center?trigger=id%2Ftest')
  })
})
