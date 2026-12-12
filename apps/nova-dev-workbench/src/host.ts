/** 桌面 Host 只转发既有用户凭据。Hub 重新校验身份、项目访问权和配置权限。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import Schema from '@deepseek-ai/schemastery'
import { Action, endpointPath, maxBody, versionHeader, wireVersion } from './protocol.ts'
import { Fault, headers, readJson } from './transport.ts'

export const name = 'nova-dev-workbench'
export const inject = ['connection']
export interface Settings { endpoint: string; tokenEnv: string }
export const Config: Schema<Settings> = Schema.object({
  endpoint: Schema.string().default(''),
  tokenEnv: Schema.string().pattern(/^[A-Z_][A-Z0-9_]*$/).default('NOVA_DEV_WORKBENCH_USER_TOKEN'),
})

/** 注册桌面工作台代理。空地址可显示 setup；实际写入必须带用户委托令牌。 */
export function apply(ctx: Context, config: Settings): void {
  const target = config.endpoint ? new URL(config.endpoint) : undefined
  if (target && (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash))
    throw new Error('NOVA_DEV_WORKBENCH_URL must be an HTTPS endpoint without credentials or query')
  ctx.effect(() => ctx.connection.fetch.register({
    path: endpointPath,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const token = process.env[config.tokenEnv]
        if (!target || !token) throw new Fault('setup', 503)
        const body = request.method === 'POST' ? JSON.stringify(Action.parse(await readJson(request, maxBody))) : undefined
        const upstream = await fetch(target, {
          method: request.method, body, redirect: 'error',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', [versionHeader]: wireVersion },
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
        })
        if (upstream.headers.get(versionHeader) !== wireVersion) throw new Fault('version', 502)
        return Response.json(await readJson(upstream, maxBody * 8), { headers, status: upstream.status })
      } catch (error) {
        const fault = error instanceof Fault ? error :
          error instanceof Error && error.name === 'ZodError' ? new Fault('invalid', 400) : new Fault('unavailable', 502)
        return Response.json({ error: fault.code }, { headers, status: fault.status })
      }
    },
  }))
}
