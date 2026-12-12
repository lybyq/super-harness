/** Worker 只读业务工具。输入始终被解析为固定 API 路径。 */
import { z } from 'zod'
import { tool } from '../app/tools/tool.ts'
import { hubRoles, requestPlatform } from './client.ts'
import type { NovaDeployment } from './config.ts'
import { gitlabAdapter, jiraAdapter } from './platforms.ts'

const name = z.string().regex(/^[A-Za-z0-9_.@-]+$/).max(160)
const Id = z.string().regex(/^[1-9][0-9]*$/)
const Input = z.discriminatedUnion('source', [
  z.object({ source: z.literal('hub'), object: name.optional(), type: z.enum(['roles', 'capability']) }),
  z.object({ source: z.literal('gitlab'), scope: Id, object: Id, type: z.enum(['issue', 'merge-request', 'pipeline', 'changes']) }),
  z.object({ source:z.literal('git-branch'), scope:Id, branch:z.string().min(1).max(200) }),
  z.object({ source: z.literal('jira'), scope: name, object: name, type:z.enum(['issue','transitions']).optional() }),
  z.object({ source: z.literal('wiki'), scope: name, object: Id }),
])

/** 注册为 DSH 工具，结果按正常工具结果落入 Session 历史。 */
export function novaReadTool(config: NovaDeployment) {
  return tool({
    name: 'nova_read',
    description: '向已授权的 Nova AI Hub、GitLab、Jira 或 Wiki 读取业务证据。GitLab scope 是项目 ID，Jira scope 是项目键。Wiki scope 是空间键。',
    schema: Input,
    async execute(input, signal) {
      if (input.source === 'hub') {
        if (input.type === 'roles') return { roles: await hubRoles(config.hub, signal) }
        return requestPlatform(config.hub, `capabilities/${encodeURIComponent(name.parse(input.object))}`, { signal })
      }
      if (input.source === 'gitlab' && config.gitlab) return gitlabAdapter(config.gitlab).read(input.scope, input.object, input.type, signal)
      if (input.source === 'git-branch' && config.gitlab?.projects.includes(Number(input.scope))) {
        return requestPlatform(config.gitlab,'projects/'+input.scope+'/repository/branches/'+encodeURIComponent(input.branch),{ auth:'gitlab',signal })
      }
      if (input.source === 'jira' && config.jira) return jiraAdapter(config.jira).read(input.scope, input.object, input.type ?? 'issue', signal)
      if (input.source === 'wiki' && config.wiki) {
        if (!config.wiki.spaces.includes(input.scope)) throw new Error('Wiki 空间超出部署范围')
        const query = new URLSearchParams({ cql: `type=page AND id=${input.object} AND space="${input.scope}"`, limit: '1', expand: 'content.body.storage,content.version' })
        return requestPlatform(config.wiki, `content/search?${query}`, { signal })
      }
      throw new Error('该内网来源尚未配置')
    },
  })
}
