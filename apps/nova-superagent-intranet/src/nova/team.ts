/** 通过企业插件已有的 team 模式启动模板成员、依赖任务与工作树。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { z } from 'zod'
import { family } from '../kv.ts'
import type { Store } from '../app/store.ts'
import type { NovaDeployment } from './config.ts'
export interface TeamRecord { template:string; status:'starting'|'started'|'partial'|'unknown'; detail?:string; members?:string[]; tasks?:number }
export const teams=family<TeamRecord>('nova:v2:team:')
const Reply=z.object({ ok:z.literal(true),value:z.object({ sessionId:z.string(),outcome:z.enum(['team-started','team-partial']),
  members:z.array(z.object({ name:z.string() })),tasks:z.array(z.unknown()) }) })

export async function applyTeam(ctx:Context, store:Store, config:NovaDeployment, scenario:string, sessionId:string, task:string) {
  const k=teams(sessionId), old=store.get(k)
  if (old?.status==='started') return
  if (old) throw new Error('团队启动结果需在 AI Hub 团队页核对，已阻止重复创建成员')
  const selection=config.scenarios.find(s=>s.id===scenario)
  if (!selection) throw new Error('场景已撤下，请重新选择')
  const connection=ctx.get('connection')
  if (!connection) throw new Error('需要 Nova 企业 Host connection 服务')
  const peer=connection.createPeer({ principal:{ kind:'owner' },interactions:'none' })
  try {
    const api=connection.createSharedFetchHandler('/api')
    const url='http://localhost/api/nova-hub/'
    const templates=await api.fetch(new Request(url+'templates'),peer)
    if (!templates.ok) throw new Error('无法读取 AI Hub 团队模板')
    const catalog=z.object({ ok:z.literal(true),value:z.array(z.object({ id:z.string(),kind:z.string(),roles:z.array(z.string()) })) }).parse(await templates.json())
    if (!catalog.value.some(t=>t.id===selection.templateId && t.kind==='team' && t.roles.length)) throw new Error('团队模板未找到或无成员')
    const receipt:TeamRecord={ template:selection.templateId,status:'starting' }
    store.set(k,receipt)
    try {
      const reply=await api.fetch(new Request(url+'role-apply',{ method:'POST',headers:{ 'content-type':'application/json' },
        body:JSON.stringify({ sessionId,templateId:selection.templateId,team:true,task:task.slice(0,16000) }) }),peer)
      if (!reply.ok) throw new Error('团队调用 HTTP '+reply.status)
      const { value }=Reply.parse(await reply.json())
      if (value.sessionId!==sessionId) throw new Error('团队返回不同的会话')
      receipt.status=value.outcome==='team-started'?'started':'partial'; receipt.members=value.members.map(m=>m.name); receipt.tasks=value.tasks.length
    } catch (error) { receipt.status='unknown'; receipt.detail=error instanceof Error?error.message:'团队响应未知' }
    store.set(k,receipt)
    if (receipt.status!=='started') throw new Error('团队部分创建或结果不明。请在 AI Hub 检查成员与共享任务')
  } finally { await peer.dispose() }
}
