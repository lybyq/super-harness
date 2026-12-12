/** Hub 只需提供已有登录和目录仓储。部署方把此函数挂到自己的 API 路由。 */
import { createWorkbench, endpointPath, type Hub } from '@nova-cbb/dsh-dev-workbench/hub'
import { dispatchToSuperAgent } from '@nova-cbb/dsh-dev-workbench/superagent-bridge'

type ExistingHub = Omit<Hub, 'dispatch'> & {
  projectCenter(id: string): Promise<{ url: string; proxyToken: string } | undefined>
}

/**
 * @param file Hub 服务进程独占的 SQLite 文件路径。
 * @param existing 已有认证、角色/场景/团队版本管理及项目权限解析。
 * @returns 将 fetch 注册到 path；所有请求排空后调用 close。
 */
export function mountDevelopmentWorkbench(file: string, existing: ExistingHub) {
  const workbench = createWorkbench({ file, hub: {
    access: request => existing.access(request),
    catalog: user => existing.catalog(user),
    capabilities: user => existing.capabilities(user),
    save: (user, entry) => existing.save(user, entry),
    project: (user, id) => existing.project(user, id),
    async dispatch(user, id, task, signal) {
      const center = await existing.projectCenter(id)
      if (!center) throw new Error('Project center binding is missing')
      return dispatchToSuperAgent(center.url, center.proxyToken, user.user, task, signal)
    },
  } })
  return { path: endpointPath, ...workbench }
}
