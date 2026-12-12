/** 内网 HTTP 客户端。地址由部署固定，每个请求限制响应体、等待时间和重定向。 */
import { z } from 'zod'
import { credential, type NovaDeployment } from './config.ts'

type Connection = NovaDeployment['hub']
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

/** 保留状态码供调用者区分权限失败和连通性失败。 */
export class PlatformFailure extends Error {
  constructor(readonly status: number) {
    super(`内网平台请求失败，HTTP ${status}。请核对项目范围和凭据。`)
  }
}

/** 请求固定部署地址下的 API，调用者负责提供已校验的相对路径。 */
export async function requestPlatform(connection: Connection, relative: string, options: {
  signal?: AbortSignal | undefined
  method?: 'PUT'
  auth?: 'gitlab'
  json?: unknown
} = {}): Promise<unknown> {
  const base = new URL(connection.url)
  base.pathname = base.pathname.replace(/\/+$/, '') + '/'
  const url = new URL(relative, base)
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.username || url.password) {
    throw new Error('内网请求超出部署配置的范围')
  }
  const headers = new Headers({ accept: 'application/json' })
  const token = credential(connection.tokenEnv)
  if (token) headers.set(options.auth === 'gitlab' ? 'private-token' : 'authorization', options.auth === 'gitlab' ? token : `Bearer ${token}`)
  const deadline = AbortSignal.timeout(15_000)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const post = options.json !== undefined
  if (post) headers.set('content-type', 'application/json')
  const response = await fetch(url, {
    method: options.method ?? (post ? 'POST' : 'GET'), headers, redirect: 'error', signal,
    ...(post ? { body: JSON.stringify(options.json) } : {}),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new PlatformFailure(response.status)
  }
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new Error('内网平台响应超出读取上限')
      }
      chunks.push(part.value)
    }
  } finally {
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : null
}

const roleRow = z.object({ id: z.string(), name: z.string().optional(), displayName: z.string().optional(), version: z.string().optional(),
  published: z.boolean().optional(), versions: z.array(z.object({ version: z.string(), published: z.boolean().optional() })).optional() })
const roles = z.union([z.array(roleRow), z.object({ items: z.array(roleRow) }).transform(r => r.items)])

/** 查询 Hub 实际发布的角色列表。 */
export async function hubRoles(connection: Connection, signal?: AbortSignal) {
  const value = roles.parse(await requestPlatform(connection, 'roles?view=published', { signal }))
  return value.flatMap((row) => {
    const version = row.versions?.find(item => item.published === true)?.version ??
      (row.published === true ? row.version : undefined)
    return version ? [{ id: row.id, name: row.displayName ?? row.name, version }] : []
  })
}

const DesiredRole = z.object({
  role: z.object({ metadata: z.object({ id: z.string(), displayName: z.string(), description: z.string().optional(), version: z.string() }) }),
  versions: z.record(z.string(), z.string()),
})

/** 使用现有 Hub 解析接口取已发布角色与精确依赖版本。 */
export async function resolveHubRole(connection: Connection, id: string, version: string) {
  const result = DesiredRole.parse(await requestPlatform(connection, 'resolve', {
    json: { role: id, scope: 'project', runtime: 'deepseek-harness' },
  }))
  if (result.role.metadata.id !== id || result.role.metadata.version !== version) {
    throw new Error('AI Hub 角色版本已变化，请刷新后重新提交')
  }
  return result
}
