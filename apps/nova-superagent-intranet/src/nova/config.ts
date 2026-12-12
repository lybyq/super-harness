/** 由部署管理员提供的地址、项目范围和环境变量引用。 */
import { z } from 'zod'

const env = z.string().regex(/^[A-Z][A-Z0-9_]+$/)
const endpoint = z.url().transform(value => new URL(value)).refine(url =>
  !url.username && !url.password && !url.search && !url.hash &&
  (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')),
'使用 HTTPS，或本机验收的 127.0.0.1 HTTP 地址')
const client = z.object({ url: endpoint, tokenEnv: env.optional() }).strict()
const source = client.extend({ webhookEnv: env, robotIds: z.array(z.string().min(1)).default([]),
  mention: z.string().regex(/^@[A-Za-z0-9_.-]+$/).default('@nova'),
  reply: z.enum(['panel', 'automatic']).default('panel') })

/** 地址首次加载时统一校验，预览面板无权修改部署连接。 */
export const NovaConfig = z.object({
  repository: z.string().regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/),
  agentName: z.string().min(1).default('nova-agent'),
  hub: client,
  gitlab: source.extend({ projects: z.array(z.number().int().positive()).nonempty() }).strict().optional(),
  jira: source.extend({ projects: z.array(z.string().regex(/^[A-Z][A-Z0-9]+$/)).nonempty() }).strict().optional(),
  wiki: client.extend({ spaces: z.array(z.string().regex(/^[\w-]+$/)).nonempty() }).strict().optional(),
  mentionDispatch: z.enum(['work-item','assess']).default('work-item'),
  // 每个共享实例对应一个项目和一个独立 stateDir，由登录代理证明用户身份。
  portalUrl: endpoint.optional(),
  center: z.object({
    origin: endpoint, proxyTokenEnv: env,
    members: z.array(z.string().min(1)).nonempty(),
    approvers: z.array(z.string().min(1)).default([]),
    actions: z.array(z.enum(['git-commit','git-mr','git-review','git-approve','jira-transition','jira-assign','wiki-append'])).default([]),
    targetBranch: z.string().regex(/^[\w/-]+$/).default('main'),
  }).strict().optional(),
  scenarios: z.array(z.object({ id: z.string().regex(/^[\w-]+$/), name: z.string().min(1),
    templateId: z.string().regex(/^[\w.-]+$/) }).strict()).default([]),
  defaultScenario: z.string().optional(),
  lanxin: source.extend({ native:z.object({ appId:z.string().min(1),orgId:z.string().min(1),aesKeyEnv:env,appSecretEnv:env }).strict().optional(), groups: z.array(z.string().regex(/^[\w-]+$/)).nonempty() }).strict().optional(),
  scopeRole: z.string().regex(/^[\w.@-]+$/).optional(),
  applyRoles: z.boolean().default(false),
  workerToolNames: z.array(z.string().regex(/^[A-Za-z0-9_.-]{1,160}$/)).max(128).default([]),
}).strict().refine(c => !c.scenarios.length || (c.applyRoles && !c.scopeRole), '团队场景需要 applyRoles，且不能与 scopeRole 同时配置')
  .refine(c => !c.defaultScenario || c.scenarios.some(s => s.id === c.defaultScenario), '默认场景未定义')
  .refine(c => new Set(c.scenarios.map(s => s.id)).size === c.scenarios.length, '场景标识重复')
  .refine(c => !c.center || c.center.approvers.every(id => c.center!.members.includes(id)), '审批人须属于当前项目')
  .refine(c => !c.center || c.center.origin.pathname === '/', '共享中心 origin 只填写协议和主机端口')

export type NovaDeployment = z.infer<typeof NovaConfig>

/** 只从宿主进程读取凭据引用。值留在请求头里。 */
export function credential(name: string | undefined): string | undefined {
  if (!name) return undefined
  const token = process.env[name]
  if (!token || /[\r\n]/.test(token)) throw new Error(`内网连接凭据未配置或格式无效：${name}`)
  return token
}
