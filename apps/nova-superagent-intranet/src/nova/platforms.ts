/** GitLab、Jira 和可扩展的内网平台适配接口。 */
import { z } from 'zod'
import { key, threadKey, type Trigger, type ThreadRef } from '../core/index.ts'
import type { NovaDeployment } from './config.ts'
import { requestPlatform } from './client.ts'

/** 一次已认证的原生事件。source 和 scope 由适配器从结构化字段派生。 */
export interface PlatformEvent {
  trigger: Trigger
  closed?: 'closed' | 'merged'
}

/** 接入方负责原始事件解码、读取范围和可选回写。工作单核心保存规范化 Trigger。 */
export interface PlatformAdapter {
  id: string
  label: string
  webhookEnv: string
  webhookHeader: string
  scopes: readonly string[]
  replyMode: 'panel' | 'automatic'
  link?(scope: string, object: string, type: string): string
  decode(body: unknown, headers: Readonly<Record<string, string | string[] | undefined>>): PlatformEvent | undefined
  read(scope: string, object: string, type: string, signal?: AbortSignal): Promise<unknown>
  post(scope: string, object: string, type: string, text: string, idempotencyKey: string): Promise<void>
}

const Positive = z.number().int().positive()
const Tag = z.string().min(1).max(180)
const GitLab = z.object({
  object_kind: z.enum(['merge_request', 'note', 'issue', 'pipeline']),
  project: z.object({ id: Positive, web_url: z.url().optional() }),
  user: z.object({ id: Positive, bot: z.boolean().optional() }).optional(),
  object_attributes: z.object({
    id: Positive, iid: Positive.optional(), action: z.string().optional(), state: z.string().optional(),
    title: z.string().optional(), description: z.string().optional(), note: z.string().optional(),
    updated_at: z.string().optional(), created_at: z.string().optional(), url: z.url().optional(),
    system: z.boolean().optional(), noteable_type: z.string().optional(), status: z.string().optional(),
  }),
  merge_request: z.object({ iid: Positive, title:z.string().optional(), description:z.string().nullish() }).optional(),
  issue: z.object({ iid: Positive, title:z.string().optional(), description:z.string().nullish() }).optional(),
})
const Jira = z.object({
  webhookEvent: z.enum(['jira:issue_created', 'jira:issue_updated', 'comment_created', 'comment_updated']),
  timestamp: z.number().int().positive(),
  user: z.object({ accountId: Tag.optional(), key: Tag.optional() }).optional(),
  issue: z.object({ key: z.string().regex(/^[A-Z][A-Z0-9]+-[1-9][0-9]*$/),
    fields: z.object({ summary: z.string(), description: z.string().nullish(), project: z.object({ key: Tag }) }) }),
  comment: z.object({ id: Tag, body: z.string(), updated: z.string().optional(),
    author:z.object({ key:Tag.optional(),accountId:Tag.optional() }).optional(),
    updateAuthor:z.object({ key:Tag.optional(),accountId:Tag.optional() }).optional() }).optional(),
  changelog: z.object({ id: Tag }).optional(),
})

function includesMention(text: string, mention: string): boolean {
  const names = [mention, '@nova', '@nova-agent']
  const normalized = text.replace(/\[~([\w.-]+)\]/g, '@$1')
  return normalized.split(/[^@A-Za-z0-9_.-]+/).some(word => names.includes(word.replace(/[.]+$/, '')))
}

function time(value: string | number | undefined): string {
  const milliseconds = value === undefined ? Date.now() : typeof value === 'string' ? Date.parse(value) : value
  return new Date(Number.isFinite(milliseconds) ? milliseconds : Date.now()).toISOString()
}

export function event(input: {
  source: string; id: string; scope: string; object: string; type: string; actor: string; human: boolean
  mention: string; at: string; text: string; url?: string
}): Trigger {
  const thread: ThreadRef = { source: input.source, id: `${input.scope}/${input.type}/${input.object}` }
  return {
    id: key(input.source, input.scope, input.id), source: input.source, threads: [thread],
    actor: { source: input.source, id: input.actor }, human: input.human,
    ...(input.human && includesMention(input.text, input.mention) ? { addressed: 'mention' as const } : {}),
    at: input.at, text: input.text.slice(0, 16_000), ...(input.url ? { url: input.url } : {}),
    channel: { source: input.source, thread: threadKey(thread),
      address: { scope: input.scope, object: input.object, type: input.type } },
    meta: { scope: input.scope, object: input.object, type: input.type },
  }
}

const allowed = (scopes: readonly string[], scope: string): void => {
  if (!scopes.includes(scope)) throw new Error('对象所属项目超出部署范围')
}
const positiveId = z.string().regex(/^[1-9][0-9]*$/)
const marker = (id: string) => `[nova-delivery:${key(id)}]`

function trustedLink(base: URL, value: string | undefined): string | undefined {
  if (!value) return undefined
  const target = new URL(value)
  return target.origin === base.origin && !target.username && !target.password ? target.href : undefined
}

/** GitLab Self-Managed 的 Issue、MR、Discussion Note 和 Pipeline。 */
export function gitlabAdapter(config: NonNullable<NovaDeployment['gitlab']>): PlatformAdapter {
  const scopes = config.projects.map(String)
  const mrPath = (scope: string, object: string) =>
    `projects/${positiveId.parse(scope)}/merge_requests/${positiveId.parse(object)}`
  const issuePath = (scope: string, object: string) =>
    `projects/${positiveId.parse(scope)}/issues/${positiveId.parse(object)}`
  return {
    id: 'gitlab', label: 'GitLab', webhookEnv: config.webhookEnv, webhookHeader: 'x-gitlab-token', scopes, replyMode: config.reply,
    decode(body, headers) {
      const { object_kind: kind, project, user, object_attributes: attrs, merge_request: mr, issue } = GitLab.parse(body)
      const scope = String(project.id)
      const actor = user ? String(user.id) : ''
      if (attrs.system || user?.bot || config.robotIds.includes(actor) || !scopes.includes(scope)) return undefined
      const referenced = mr ? 'merge-request' : issue ? 'issue' : undefined
      const type = referenced ?? (kind === 'merge_request' ? 'merge-request' : kind)
      const iid = mr?.iid ?? issue?.iid ?? attrs.iid ?? (kind === 'pipeline' ? attrs.id : undefined)
      if (!iid || type === 'note') return undefined
      const timeStamp = attrs.updated_at ?? attrs.created_at ?? ''
      const delivery = headers['idempotency-key'] ?? headers['x-gitlab-event-uuid']
      const suffix = typeof delivery === 'string' && delivery.length <= 200 ? delivery :
        `${attrs.id}:${timeStamp}:${attrs.action ?? attrs.status ?? attrs.state ?? kind}`
      const url = trustedLink(config.url, attrs.url)
      const trigger = event({ source: 'gitlab', id: `${kind}:${suffix}`, scope, object: String(iid), type, actor,
        human: !!user && !user.bot && kind !== 'pipeline', mention: config.mention, at: time(timeStamp),
        text: attrs.note ?? [attrs.title, attrs.description, attrs.status].filter(Boolean).join('\n'),
        ...(url ? { url } : {}) })
      // 点名只按本次正文判断。父工单描述仅作为执行资料，历史提及不能触发新派单。
      const parent = mr ?? issue
      if (kind === 'note' && parent) trigger.text = [trigger.text, parent.title, parent.description].filter(Boolean).join('\n\n').slice(0,16000)
      const closed = kind === 'merge_request' ?
        (attrs.action === 'merge' || attrs.state === 'merged' ? 'merged' :
          attrs.action === 'close' || attrs.state === 'closed' ? 'closed' : undefined) : undefined
      return { trigger, ...(closed ? { closed } : {}) }
    },
    read(scope, object, type, signal) {
      allowed(scopes, scope)
      if (!['issue', 'pipeline', 'merge-request', 'changes'].includes(type)) throw new Error('GitLab 对象类型不受支持')
      const path = type === 'issue' ? issuePath(scope, object) : type === 'pipeline' ?
        `projects/${positiveId.parse(scope)}/pipelines/${positiveId.parse(object)}` : mrPath(scope, object)
      return requestPlatform(config, path + (type === 'changes' ? '/diffs?per_page=20' : ''), { auth: 'gitlab', signal })
    },
    async post(scope, object, type, text, idempotencyKey) {
      allowed(scopes, scope)
      if (type !== 'merge-request' && type !== 'issue') throw new Error('该 GitLab 对象没有评论通道')
      const path = (type === 'merge-request' ? mrPath(scope, object) : issuePath(scope, object)) + '/notes'
      const tag = marker(idempotencyKey)
      const past = z.array(z.object({ body: z.string() })).parse(
        await requestPlatform(config, path + '?sort=desc&order_by=created_at&per_page=100', { auth: 'gitlab' }))
      if (past.some(note => note.body.includes(tag))) return
      await requestPlatform(config, path, { auth: 'gitlab', json: { body: `${text}\n\n${tag}` } })
    },
  }
}

/** Jira Data Center 的 Issue 与评论。Jira 管理员须在可信入口校验 Webhook 来源。 */
export function jiraAdapter(config: NonNullable<NovaDeployment['jira']>): PlatformAdapter {
  const scopes = config.projects
  const issuePath = (scope: string, object: string) => {
    allowed(scopes, scope)
    if (!object.startsWith(scope + '-') || !positiveId.safeParse(object.slice(scope.length + 1)).success) {
      throw new Error('Jira 工单与项目范围不匹配')
    }
    return `issue/${encodeURIComponent(object)}`
  }
  const browse = (scope: string, object: string): string => {
    issuePath(scope, object)
    const url = new URL(config.url)
    url.pathname = url.pathname.replace(/\/rest\/api\/[^/]+\/?$/, '') + `/browse/${encodeURIComponent(object)}`
    return url.href
  }
  return {
    id: 'jira', label: 'Jira', webhookEnv: config.webhookEnv, webhookHeader: 'x-nova-webhook-token', scopes, replyMode: config.reply,
    link: browse,
    decode(body) {
      const value = Jira.parse(body)
      const scope = value.issue.fields.project.key
      const sender = value.user ?? (value.webhookEvent === 'comment_updated' ? value.comment?.updateAuthor : value.comment?.author)
      const actor = sender?.key ?? sender?.accountId ?? ''
      if (config.robotIds.includes(actor) || !scopes.includes(scope) || !value.issue.key.startsWith(scope + '-')) return undefined
      const trigger = event({ source: 'jira', scope, object: value.issue.key, type: 'issue', actor, human: !!actor,
        id: `${value.webhookEvent}:${value.issue.key}:${value.comment?.id ?? value.changelog?.id ?? ''}:${value.comment?.updated ?? value.timestamp}`,
        mention: config.mention, at: time(value.timestamp), url: browse(scope, value.issue.key),
        text: value.comment?.body ?? [value.issue.fields.summary, value.issue.fields.description].filter(Boolean).join('\n') })
      if (value.comment) trigger.text = [trigger.text,value.issue.fields.summary,value.issue.fields.description].filter(Boolean).join('\n\n').slice(0,16000)
      return { trigger }
    },
    read(scope, object, type, signal) {
      if (type === 'transitions') return requestPlatform(config,issuePath(scope,object)+'/transitions',{ signal })
      if (type !== 'issue') throw new Error('Jira 连接器支持按 Issue 读取')
      return requestPlatform(config, issuePath(scope, object) + '?fields=summary,description,status,issuelinks,updated', { signal })
    },
    async post(scope, object, type, text, idempotencyKey) {
      if (type !== 'issue') throw new Error('Jira 连接器支持按 Issue 回写')
      const path = issuePath(scope, object) + '/comment'
      const tag = marker(idempotencyKey)
      const past = z.object({ comments: z.array(z.object({ body: z.string() })) }).parse(
        await requestPlatform(config, path + '?orderBy=-created&maxResults=100'))
      if (past.comments.some(comment => comment.body.includes(tag))) return
      await requestPlatform(config, path, { json: { body: `${text}\n\n${tag}` } })
    },
  }
}
