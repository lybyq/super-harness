/** 调用同一个 DSH Host 上已加载的 Nova 企业插件完成角色能力应用。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import type { Store } from '../app/store.ts'
import type { Ticket } from '../core/index.ts'
import type { Key } from '../kv.ts'
import { applyTeam } from './team.ts'
import { hubRoles, resolveHubRole } from './client.ts'
import type { NovaDeployment } from './config.ts'

/** 角色应用成功后记录会话；版本已变更时暂停执行，由操作者重新提交。 */
export async function applyNovaRole(ctx: Context, config: NovaDeployment, store: Store, ticket: Ticket, sessionId: string): Promise<void> {
  const origin = store.triggers.get(ticket.origin.triggerId)
  const meta = origin?.meta
  const scenario = typeof meta?.scenario === 'string' ? meta.scenario : (!meta?.roleId ? config.defaultScenario : undefined)
  if (scenario) return applyTeam(ctx, store, config, scenario, sessionId, origin?.text || ticket.title)
  const id = typeof meta?.roleId === 'string' ? meta.roleId : config.scopeRole
  if (!id) return
  const receipt = `nova:role:${sessionId}:${id}` as Key<string>
  if (store.get(receipt)) return
  const available = (await hubRoles(config.hub)).find(role => role.id === id)
  if (!available || (meta?.version && meta.version !== available.version)) throw new Error('AI Hub 角色版本不可用，请按已发布版本重新提交')
  await resolveHubRole(config.hub, id, available.version)
  const connection = ctx.get('connection')
  if (!connection) throw new Error('角色应用需要 DSH Host connection 服务')
  // rc.5 的内部 Fetch 要求显式 Peer。部署启用角色应用后，受信任的 Host 插件以主机操作员身份调用。
  const peer = connection.createPeer({ principal: { kind: 'owner' }, interactions: 'none' })
  try {
    const response = await connection.createSharedFetchHandler('/api').fetch(new Request('http://localhost/api/nova-hub/role-apply', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, roles: [id], team: false }),
    }), peer)
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`Nova 企业插件无法应用角色，HTTP ${response.status}。请检查角色与能力安装条件。`)
    }
    const result = z.object({ ok: z.literal(true), value: z.object({ outcome: z.literal('queued'), sessionId: z.string() }) })
      .parse(await response.json())
    if (result.value.sessionId !== sessionId) throw new Error('Nova 企业插件返回了不同的执行会话')
    store.set(receipt, available.version)
  } finally {
    await peer.dispose()
  }
}
