/** 将 GitLab MR 绑定到原型的 Follow 记录与关闭流程。 */
import { z } from 'zod'
import { threadKey, type Ticket } from '../core/index.ts'
import type { SourceContext } from '../sources/host.ts'
import type { NovaDeployment } from './config.ts'
import { gitlabAdapter } from './platforms.ts'

/** Host 注入配置和来源上下文，便于同一事务保存绑定和报告。 */
export interface GitLabBinding {
  config: NonNullable<NovaDeployment['gitlab']>
  context(): SourceContext
}

const MergeRequest = z.object({
  iid: z.number(), state: z.string(), source_branch: z.string(), source_project_id: z.number().optional(),
  author: z.object({ id: z.number() }), web_url: z.url(),
})

/** 只接受原工作单的 MR，或白名单机器人在工作单分支上创建的同项目 MR。 */
export async function prepareGitlabMergeRequest(binding: GitLabBinding, ticket: Ticket,
  iid: number, explicitProject: number | undefined, signal: AbortSignal) {
  const context = binding.context()
  const origin = context.triggers.get(ticket.origin.triggerId)
  const original = origin?.source === 'gitlab' && typeof origin.meta.scope === 'string' ? origin.meta : undefined
  const scope = original?.scope ?? explicitProject ?? (binding.config.projects.length === 1 ? binding.config.projects[0] : undefined)
  if (scope === undefined || (original && explicitProject !== undefined && String(explicitProject) !== scope)) {
    throw new Error('请提供该工作单对应的 GitLab 项目编号')
  }
  const mr = MergeRequest.parse(await gitlabAdapter(binding.config).read(String(scope), String(iid), 'merge-request', signal))
  if (mr.iid !== iid) throw new Error('GitLab 返回了不同的合并请求')
  const own = binding.config.robotIds.includes(String(mr.author.id)) && mr.source_project_id === Number(scope) &&
    !!ticket.execution?.name && mr.source_branch.split('/').at(-1) === ticket.execution.name
  const started = original?.type === 'merge-request' && original.object === String(iid)
  if (!own && !started) throw new Error('合并请求必须来自原触发事件，或由已配置机器人在任务分支创建')
  return { open: mr.state === 'opened', thread: { source: 'gitlab', id: `${scope}/merge-request/${iid}` }, own, url: mr.web_url }
}

/** 同一个活动 MR 只允许由一张工作单作为自己的变更跟踪。 */
export function claimGitlabMergeRequest(context: SourceContext, ticket: Ticket,
  target: Awaited<ReturnType<typeof prepareGitlabMergeRequest>>): void {
  if (!target.open) return
  const key = threadKey(target.thread)
  if (context.tickets.open().some(item => item.id !== ticket.id && item.follows?.some(follow => follow.thread === key && follow.own && !follow.closed))) {
    throw new Error('该合并请求已经绑定到另一张活动工作单')
  }
  context.tickets.bindThread(ticket.id, target.thread, target.own)
  context.threads.describe(key, { url: target.url })
}
