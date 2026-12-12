/// <reference types="node" />
/// <reference lib="es2024" />
/** 接线实验：原样官方 Engine → 异步执行端口 → 当前 Nova 角色/团队 → 真实 Harness Loop。 */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '../../../packages/test-support/agent-loop-testkit/src/index.ts'
import { freezeMessage, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import TeamService from '@deepseek-ai/dsh-experimental-agent-team'
import { MemoryCredentials } from '../../../packages/credentials/credentials/tests/memory.ts'
import { MockAdapter, textResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../packages/subagent/subagent/tests/working-directory-fixture.ts'
import { TestSessionQuery } from '../../../packages/experimental/agent-team/tests/test-session-query.ts'
import { Engine, MemoryRepositories, key, latestAssignment, ticketStage } from '../../../nova/superagent-integration/third-party/superagent-core/index.ts'
import type { Candidate, Policy, Trigger } from '../../../nova/superagent-integration/third-party/superagent-core/index.ts'
import { EffectBridge } from '../../../nova/superagent-integration/src/effect-bridge.ts'
import { roleRuntime } from '../src/role-runtime.ts'
import { roleAccess, mcpPrefix } from '../src/role-access.ts'
import type { ApplicationPlan, InstalledCapability, RoleSummary } from '../src/types.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

const frontend: Omit<RoleSummary, 'selectable'> = { id: 'frontend', name: '前端工程师', version: '1.0.0', description: '检查 TypeScript，并用中文报告验证结果。' }
const backend: Omit<RoleSummary, 'selectable'> = { id: 'backend', name: '后端工程师', version: '1.0.0', description: '检查接口，并用中文报告验证结果。' }
const capability = (id: string): InstalledCapability => ({ id, version: '1.0.0', enabled: true, installed: true, activation: 'active' })
const plan = (ids: string[]): ApplicationPlan => ({ capabilities: ids.map(capability), permissions: [], missingRuntimeBindings: [] })

/** @param options 测试选择；不是生产配置或远端授权。 @returns 每次独立的真实 Loop、角色服务与领域 Engine。 */
async function setup(options: { team?: boolean; broken?: boolean; afterPrepared?: () => Promise<void> } = {}) {
  const ctx = new Context()
  const root = mkdtempSync(join(tmpdir(), 'nova-superagent-lab-'))
  const owned: { roles?: ReturnType<typeof roleRuntime> } = {}
  cleanups.push(async () => {
    await owned.roles?.close()
    await ctx.fiber.dispose()
    // 只清理本测试独占分配的临时目录，先等待会话和队友全部释放。
    rmSync(root, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  await ctx.plugin(TeamService)
  await ctx.plugin(MemoryCredentials)
  const adapter = new MockAdapter(Array.from({ length: 12 }, () => textResponse('已检查测试项目，结果等待人工审阅。')))
  ctx.llm.registerAdapter(['mock'], adapter)
  const access = roleAccess(ctx)
  const lifecycle = { list: async () => ['jira-mcp', 'dbhub'].map(capability), mutate: vi.fn(), access }
  const roleService = roleRuntime(ctx, credentialKey('nova-superagent-lab', 'roles'), lifecycle, 'spawn')
  owned.roles = roleService
  const repo = new MemoryRepositories()
  const candidates: Candidate[] = []
  const agents = new Map<string, Agent>()
  const deliveries = new Map<string, Set<string>>()
  const trace: { action: string; ticketId: string }[] = []
  const policy: Policy = {
    version: '接线实验-1', paused: false, evalTimeoutMs: 60000,
    // 输入是本地测试构造的可信 actor；生产来源必须先完成身份及项目验证。
    gate: trigger => trigger.actor.id === '测试用户'
      ? { admissible: true, strength: 'explicit', basis: { via: 'listed' } }
      : { admissible: false, reason: '测试身份未获准' },
    revalidate: () => true, admitsInferred: () => false,
  }
  const bridge = new EffectBridge(repo, () => engine, {
    async prepare(ticket) {
      trace.push({ action: '准备角色', ticketId: ticket.id })
      let agent = agents.get(ticket.id)
      if (!agent) {
        const handle = await ctx.agents.create({ sessionId: SessionId(`nova-lab-${ticket.id}`), meta: { cwd: root }, agentOptions: { provider: 'mock', model: 'mock' } })
        agent = handle.agent
        agents.set(ticket.id, agent)
      }
      // 计划来自测试夹具，不模拟已经连接真实 Hub；生产应接提取后的可信解析服务。
      const selectedPlan = options.broken ? { ...plan([]), missingRuntimeBindings: ['不可用运行绑定'] } : plan(['jira-mcp', ...(options.team ? ['dbhub'] : [])])
      const task = repo.triggers.get(ticket.origin.triggerId)?.text
      const result = await roleService.apply({
        sessionId: agent.id, roles: options.team ? [frontend, backend] : [frontend],
        plan: selectedPlan, team: options.team ?? false, task,
        memberPlans: [{ id: frontend.id, plan: plan(['jira-mcp']) }, { id: backend.id, plan: plan(['dbhub']) }],
      })
      if (result.outcome === 'team-partial') throw new Error('团队部分启动，保留现存成员待处理。')
      await options.afterPrepared?.()
    },
    async deliver(ticket) {
      const agent = agents.get(ticket.id)
      if (!agent) throw new Error('角色准备尚未创建受管理会话。')
      const sent = deliveries.get(ticket.id) ?? new Set<string>()
      deliveries.set(ticket.id, sent)
      const ids: string[] = []
      const originId = `origin:${ticket.origin.triggerId}`
      if (!sent.has(originId)) {
        const origin = repo.triggers.get(ticket.origin.triggerId)
        if (!origin) throw new Error('找不到首次工作请求。')
        agent.followup(freezeMessage({ id: MessageId(key('nova-lab-origin', ticket.id, origin.id)), role: 'user', content: [{ type: 'text', text: origin.text }], source: { kind: 'user' } }))
        sent.add(originId)
        trace.push({ action: '交付任务', ticketId: ticket.id })
      }
      for (const input of ticket.inputs.filter(item => ticket.undelivered.includes(item.id))) {
        if (input.kind !== 'trigger') throw new Error('接线实验只支持明确的人工 Trigger。')
        if (!sent.has(input.id)) {
          const trigger = repo.triggers.get(input.triggerId)
          if (!trigger) throw new Error('找不到原始输入。')
          agent.followup(freezeMessage({ id: MessageId(key('nova-lab-input', ticket.id, input.id)), role: 'user', content: [{ type: 'text', text: trigger.text }], source: { kind: 'user' } }))
          sent.add(input.id)
          trace.push({ action: '交付任务', ticketId: ticket.id })
        }
        ids.push(input.id)
      }
      return ids
    },
    async stop(ticket) {
      const agent = agents.get(ticket.id)
      if (!agent) return
      const members = hMembers(agent)
      for (const target of members) target.cancel({ kind: 'user' })
      await Promise.all(members.map(target => target.whenIdle()))
      trace.push({ action: '已停止', ticketId: ticket.id })
    },
  })
  function hMembers(lead: Agent): Agent[] {
    return [lead, ...ctx.agentTeams.listMembers(lead).flatMap((member) => {
      const agent = ctx.agents.get(member.id)
      return agent ? [agent] : []
    })]
  }
  const engine: Engine = new Engine({
    repo, policy: () => policy, scope: { scope: () => ({ listened: true, observed: false }) },
    assessor: { request: (candidate) => { candidates.push(candidate) } }, executor: bridge,
    // 测试入口无外部回复渠道；任何意外发送都直接失败，不假装已经送达。
    outbox: { send: () => { throw new Error('接线实验未接外部渠道。') }, status: () => undefined, withdraw: () => {} },
  })
  const trigger = (id: string, actor = '测试用户'): Trigger => ({ id, source: 'desktop-lab', threads: [{ source: 'desktop-lab', id: '任务对话' }], actor: { source: 'desktop-lab', id: actor }, human: true, at: new Date().toISOString(), text: '请检查此项目类型，并提交可审阅的结果。', meta: {} })
  function accept(id = '明确请求'): string {
    engine.receive(trigger(id)); engine.evaluateDue()
    const candidate = candidates.at(-1)
    if (!candidate) throw new Error('没有获准的评估。')
    const decision = engine.decide(id, { kind: 'accept', evalId: candidate.evalId, title: '项目检查', scope: '本地测试项目', reason: '明确人工请求' })
    if (!decision.ticketId) throw new Error('没有创建工作单。')
    return decision.ticketId
  }
  function agentOf(ticketId: string): Agent {
    const agent = agents.get(ticketId)
    if (!agent) throw new Error('尚无会话。')
    return agent
  }
  /** @param ticketId 工作单。 @param outputRoot 可选的调用者证据目录。 @returns 真实领域记录与会话日志副本。 */
  function evidence(ticketId: string, outputRoot = process.env.NOVA_SUPERAGENT_LAB_RECEIPTS) {
    const result = {
      ticket: repo.tickets.get(ticketId), trace, session: agentOf(ticketId).session.snapshotEvents(),
      requests: adapter.requests.map(request => ({ messages: request.messages, tools: request.tools })),
    }
    if (outputRoot) {
      // 证据使用独占子目录，独立测试进程不会覆盖彼此的回执。
      const dir = mkdtempSync(join(resolve(outputRoot), 'case-'))
      writeFileSync(join(dir, '接线与会话证据.json'), JSON.stringify(result, null, 2) + '\n')
    }
    return result
  }
  return { ctx, adapter, repo, engine, bridge, trace, agents, candidates, accept, trigger, agentOf, evidence }
}

it('官方工作单先准备 Nova 角色，再向真实 Loop 投递一次，职责与任务均进入日志', async () => {
  const h = await setup()
  const ticketId = h.accept()
  expect(h.adapter.requests).toHaveLength(0)
  expect(h.agents.size).toBe(0)
  expect(await h.bridge.drain()).toEqual([])
  const agent = h.agentOf(ticketId)
  await vi.waitFor(() => { expect(h.adapter.requests).toHaveLength(1) })
  await agent.whenIdle()
  expect(h.adapter.requests).toHaveLength(1)
  const logged = JSON.stringify(h.evidence(ticketId))
  expect(logged).toContain('前端工程师')
  expect(logged).toContain('harness-role')
  expect(logged).toContain('请检查此项目类型')
  const messageIds = agent.session.snapshotEvents().filter(event => event.type === 'user/message').map(event => event.data.id)
  expect(messageIds).toContain(MessageId(key('nova-lab-origin', ticketId, '明确请求')))
  expect(h.trace.map(item => item.action)).toEqual(['准备角色', '交付任务'])
  expect(h.engine.receive(h.trigger('明确请求'))).toBe('duplicate')
  await h.bridge.drain()
  expect(h.adapter.requests).toHaveLength(1)
  expect(latestAssignment(h.repo.tickets.get(ticketId)! )?.state).toBe('running')
})

it('来源未获准时，不创建 Nova 会话也不发模型请求', async () => {
  const h = await setup()
  h.engine.receive(h.trigger('非法请求', '未授权用户')); h.engine.evaluateDue()
  expect(await h.bridge.drain()).toEqual([])
  expect(h.candidates).toHaveLength(0)
  expect(h.agents.size).toBe(0)
  expect(h.adapter.requests).toHaveLength(0)
})

it('角色运行绑定缺失时，工作单明确失败，不将 queued 当作模型执行成功', async () => {
  const h = await setup({ broken: true })
  const id = h.accept()
  const failures = await h.bridge.drain()
  expect(failures).toHaveLength(1)
  expect(failures[0]?.cause).toMatchObject({ code: 'HUB_RUNTIME_UNSUPPORTED' })
  expect(latestAssignment(h.repo.tickets.get(id)! )?.report?.state).toBe('failed')
  expect(h.adapter.requests).toHaveLength(0)
  expect(h.trace.some(item => item.action === '交付任务')).toBe(false)
})

it('角色范围会阻止真实工具执行，不只从模型 schema 中隐藏', async () => {
  const h = await setup()
  const execute = vi.fn(async () => [{ type: 'text' as const, text: '不应执行' }])
  const denied = `${mcpPrefix('dbhub')}query`
  h.ctx.tools.register(defineContentToolFixture({ name: denied, description: '测试数据库工具', parameters: {}, execute }))
  const id = h.accept()
  expect(await h.bridge.drain()).toEqual([])
  const agent = h.agentOf(id)
  await agent.whenIdle()
  const result = await h.ctx.tools.execute({ name: denied, callId: ToolCallId('nova-lab-denied'), arguments: {}, agent, signal: new AbortController().signal })
  expect(result.isError).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  expect(h.adapter.requests[0]?.tools?.map(tool => tool.name) ?? []).not.toContain(denied)
})

it('派工尚未运行就被人工停止时，排队意图不能再创建 Worker', async () => {
  const h = await setup()
  const id = h.accept()
  h.engine.stopTicket(id, '测试用户停止')
  expect(await h.bridge.drain()).toEqual([])
  expect(h.agents.size).toBe(0)
  expect(h.adapter.requests).toHaveLength(0)
  expect(h.repo.tickets.get(id)?.ended?.outcome).toBe('stopped')
})

it('成果先保留为待审阅，独立审阅动作后才提交 ready', async () => {
  const h = await setup()
  const id = h.accept()
  expect(await h.bridge.drain()).toEqual([])
  await h.agentOf(id).whenIdle()
  h.engine.report(id, { state: 'waiting', summary: '已有候选成果', question: '请审阅候选成果。' })
  expect(h.repo.tickets.get(id)?.ended).toBeUndefined()
  expect(ticketStage(h.repo.tickets.get(id)! )).toEqual({ stage: 'person', action: 'answer' })
  // 这里用显式测试动作表示批准；生产必须检查审阅者、候选版本与当前 Assignment。
  h.engine.report(id, { state: 'ready', summary: '测试人员已批准本候选。' })
  expect(h.repo.tickets.get(id)?.ended?.outcome).toBe('completed')
  expect(await h.bridge.drain()).toEqual([])
})

it('角色准备期间被停止时，已建资源收敛停止且不会交付首次模型任务', async () => {
  const prepared = barrier()
  const proceed = barrier()
  const h = await setup({ afterPrepared: async () => { prepared.release(); await proceed.promise } })
  const id = h.accept()
  const draining = h.bridge.drain()
  try {
    // 用确定屏障放置停止竞争，不靠 sleep 或定时碰撞。
    await prepared.promise
    h.engine.stopTicket(id, '准备期间停止')
  } finally { proceed.release() }
  expect(await draining).toEqual([])
  expect(h.agents.size).toBe(1)
  expect(h.agentOf(id).status).toBe('idle')
  expect(h.adapter.requests).toHaveLength(0)
  expect(h.trace.some(item => item.action === '交付任务')).toBe(false)
})

function barrier() {
  let release: () => void = () => { throw new Error('屏障尚未初始化。') }
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release: () => { release() } }
}

it('一个官方工作单可进入现有 Nova 团队，队友首请求保留逐角色范围', async () => {
  const h = await setup({ team: true })
  const names = ['jira-mcp', 'dbhub'].map(id => `${mcpPrefix(id)}read`)
  for (const name of names) h.ctx.tools.register(defineContentToolFixture({ name, description: '测试团队工具', parameters: {}, execute: async () => [] }))
  const id = h.accept()
  expect(await h.bridge.drain()).toEqual([])
  const lead = h.agentOf(id)
  expect(h.ctx.agentTeams.listMembers(lead).filter(member => member.role === 'teammate').map(member => member.name)).toEqual(['frontend', 'backend'])
  for (const [index, role] of [frontend, backend].entries()) {
    await vi.waitFor(() => {
      const request = h.adapter.requests.find(value => JSON.stringify(value.messages).includes(`${role.name}：`))
      expect(request).toBeDefined()
      const tools = request?.tools?.map(tool => tool.name) ?? []
      expect(tools).toContain(names[index])
      expect(tools).not.toContain(names[1-index])
    })
  }
  await lead.whenIdle()
  expect(h.repo.tickets.list()).toHaveLength(1)
  expect(JSON.stringify(h.evidence(id))).toContain('项目检查')
})
