/** 将内网平台的认证事件接到官方 Source、Policy、Ticket 和 Outbox。 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { mountNativeLanxin } from './lanxin-native.ts'
import { lanxinAdapter } from './lanxin.ts'
import { z } from 'zod'
import { Later } from '../app/effects.ts'
import { PlatformFailure } from './client.ts'
import type { Key } from '../kv.ts'
import type { SourceHost } from '../sources/host.ts'
import type { SourceKind } from '../sources/kind.ts'
import { credential, type NovaDeployment } from './config.ts'
import { gitlabAdapter, jiraAdapter, type PlatformAdapter } from './platforms.ts'
export type { PlatformAdapter, PlatformEvent } from './platforms.ts'

const Text = z.string().max(16_000)
const Address = z.object({ scope: z.string().min(1), object: z.string().min(1),
  type: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/) })
const SourceSettings = z.object({ observe: z.boolean().default(false) })
const title = (zh: string, en = zh) => ({ zh, en })
const approvalKey = (id: string) => `nova:reply:approved:${id}` as Key<boolean>
const hash = (value: string) => createHash('sha256').update(value).digest()

/** 使用官方 Source 扩展契约注册一种平台。第三方接入可复用这一入口。 */
export function mountPlatform(ctx: Context, host: SourceHost, adapter: PlatformAdapter, standardWebhook = true): void {
  const source: SourceKind<z.infer<typeof SourceSettings>> = {
    kind: adapter.id, title: title(adapter.label), description: title('内网事件与回写', 'Intranet events and replies'),
    schema: SourceSettings, fields: [{ key: 'observe', type: 'switch', label: title('观察未提及的事件', 'Observe unaddressed events') }],
    health: [adapter.id],
    scope({ meta }, config) {
      const result = Address.safeParse(meta)
      const listened = result.success && adapter.scopes.includes(result.data.scope)
      return listened ? { listened, observed: config.observe, row: result.data.scope } : { listened: false, reason: 'conversation_not_listed' }
    },
    policy: {
      schema: z.object({ allowed: z.array(z.object({ id: z.string().min(1), name: z.string().optional() })).default([]) }),
      fields: [{ type: 'rows', key: 'allowed', label: title('允许发起任务的账号', 'Allowed requesters'), columns: [
        { key: 'id', type: 'text', label: title('平台账号 ID', 'Actor ID') },
        { key: 'name', type: 'text', label: title('名称', 'Name'), optional: true },
      ] }],
      explicit: title('账号明确提及机器人', 'An authorized actor mentions the agent'),
      rows: () => adapter.scopes.map(id => ({ id, label: id, note: title('部署允许的项目', 'Configured project'),
        cells: { listedUnaddressed: true, unlistedAddressed: true, unlistedUnaddressed: true } })),
    },
    channel: {
      allowed: (address) => {
        const result = Address.safeParse(address)
        return result.success && result.data.type !== 'pipeline' && adapter.scopes.includes(result.data.scope)
      },
      link: (address) => {
        const result = Address.safeParse(address)
        const url = result.success && adapter.scopes.includes(result.data.scope) ?
          adapter.link?.(result.data.scope, result.data.object, result.data.type) : undefined
        return { url: url ?? '', label: title(adapter.label) }
      },
      async send(_connection, message) {
        const state = host.context(source).state
        if (adapter.replyMode !== 'automatic' && !state.get(approvalKey(message.id))) throw new Later('等待桌面批准回写')
        const { scope, object, type } = Address.parse(message.channel.address)
        try {
          await adapter.post(scope, object, type, Text.parse(message.text), message.id)
          return 'sent'
        } catch (error) {
          if (error instanceof PlatformFailure && error.status === 404) return 'gone'
          throw error
        }
      },
    },
    threadContext: {
      messageId: trigger => trigger.id,
      async read(_commands, trigger) {
        const { scope, object, type } = Address.parse(trigger.meta)
        return { messages: [], body: { resource: await adapter.read(scope, object, type) } }
      },
    },
  }
  ctx.effect(() => host.sources.register(source))
  const runtime = host.context(source)
  void runtime.ready.then(() => {
    try {
      credential(adapter.webhookEnv)
      runtime.report(adapter.id, { state: 'ready', detail: '内网事件入口就绪' })
    } catch (error) {
      runtime.report(adapter.id, { state: 'error', detail: error instanceof Error ? error.message : String(error) })
    }
  }).catch(error => ctx.logger.warn('Nova 来源启动失败：%s', String(error)))
  if (!standardWebhook) return
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: `/nova-events/v1/${adapter.id}`, handler: async (req, res) => {
    try {
      if (req.method !== 'POST') { respond(res, 405, { error: 'method_not_allowed' }); return }
      const supplied = req.headers[adapter.webhookHeader]
      const secret = credential(adapter.webhookEnv)
      if (typeof supplied !== 'string' || !secret || !timingSafeEqual(hash(supplied), hash(secret))) {
        respond(res, 401, { error: 'invalid_webhook_token' }); return
      }
      await runtime.ready
      if (!runtime.configured() || !runtime.config(adapter.id)) { respond(res, 503, { error: 'source_unavailable' }); return }
      const event = adapter.decode(await body(req), req.headers)
      if (!event) { respond(res, 202, { disposition: 'ignored' }); return }
      const disposition = await runtime.receive(event.trigger)
      const origin = event.trigger.threads[0]
      if (origin && event.closed) runtime.tickets.threadClosed(origin, event.closed, event.trigger.at)
      respond(res, 202, { triggerId: event.trigger.id, disposition })
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) { respond(res, 400, { error: 'invalid_platform_event' }); return }
      ctx.logger.warn('Nova %s 事件处理失败：%s', adapter.id, String(error))
      respond(res, 503, { error: 'event_processing_failed' })
    }
  } }))
}

export async function body(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > 512 * 1024) throw new SyntaxError('Webhook body too large')
    chunks.push(bytes)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function respond(res: ServerResponse, status: number, result: object): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(result))
}

/** 应用内网平台配置。支持部署时追加与 PlatformAdapter 一致的其他平台插件。 */
export function mountNovaSources(ctx: Context, host: SourceHost, config: NovaDeployment): void {
  ctx.effect(() => host.sources.register({
    kind: 'nova', title: title('Nova 桌面', 'Nova Desktop'), description: title('桌面工作单', 'Desktop work requests'),
    schema: z.object({}), fields: [], health: [],
    scope: ({ meta }) => meta.scope === 'desktop' ? { listened: true, observed: true, row: 'desktop' } :
      { listened: false, reason: 'conversation_not_listed' },
  }))
  if (config.gitlab) mountPlatform(ctx, host, gitlabAdapter(config.gitlab))
  if (config.lanxin?.native) mountNativeLanxin(ctx,host,config.lanxin,config.lanxin.native)
  else if (config.lanxin) mountPlatform(ctx, host, lanxinAdapter(config.lanxin))
  if (config.jira) mountPlatform(ctx, host, jiraAdapter(config.jira))
}

/** 持久批准一条已经保存在 Outbox 的消息。接收方仍会重新检查项目范围和部署权限。 */
export function approveReply(host: SourceHost, source: string, id: string): void {
  host.context({ kind: source, health: [] }).state.set(approvalKey(id), true)
}
