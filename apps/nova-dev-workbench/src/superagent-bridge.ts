/** Hub 服务端连接 Super Agent 项目工作台。使用固定项目地址和企业登录代理凭据。 */
import { z } from 'zod'
import { Fault, readJson } from './transport.ts'

/**
 * @param target 项目工作台地址，例如 https://project.example.internal/nova-center。
 * @param proxyToken 项目代理持有的凭据，来自 Hub 服务环境。
 * @param user 已由 Hub 认证并经项目授权的用户名。
 * @param task 稳定派单编号、发布角色及版本、阶段指令。
 * @param signal 上层请求取消信号。
 * @returns 项目工作台的触发记录链接。重试必须使用同一用户和编号。
 */
export async function dispatchToSuperAgent(target: string, proxyToken: string, user: string,
  task: { request: string; role: string; roleVersion: string; task: string }, signal: AbortSignal): Promise<string> {
  const url = new URL(target)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/nova-center')
    throw new Fault('configuration', 503)
  const response = await fetch(url, { method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-nova-proxy-token': proxyToken, 'x-nova-user': user, origin: url.origin },
    body: JSON.stringify({ id: task.request, role: task.role, roleVersion: task.roleVersion, task: task.task }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Fault('dispatch_unknown', 502)
  }
  const payload = z.object({ trigger: z.string().min(1).max(1200) }).parse(await readJson(response, 16 * 1024))
  url.searchParams.set('trigger', payload.trigger)
  return url.href
}
