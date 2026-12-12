/** Server-side roster for a single Super Agent deployment before SSO rollout. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Hub, Project } from './hub.ts'
import { Access, Key } from './protocol.ts'
import { Fault } from './transport.ts'
import { dispatchToSuperAgent } from './superagent-bridge.ts'

const account = z.string().trim().min(1).max(160)
const roster = z.array(z.strictObject({
  gitlab: z.strictObject({ user: z.string().regex(/^[A-Za-z0-9_.-]{1,160}$/) }),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  jira: z.strictObject({ user: account }),
  configure: z.boolean().default(false),
  projects: z.array(z.strictObject({
    id: Key, develop: z.boolean(), approve: z.boolean(), review: z.boolean(),
  })),
}))

/** The directory and credentials are resolved on the server for each request. */
export interface IntranetOptions extends Pick<Hub, 'catalog' | 'capabilities' | 'save'> {
  /** Verify the caller's personal credential before returning an account. */
  authenticate?(request: Request): Promise<{ source: 'gitlab' | 'jira'; user: string } | undefined>
  members(): Promise<z.input<typeof roster>>
  projects(): Promise<readonly {
    id: string
    name: string
    git: Project
    center: string
    proxyToken: string
  }[]>
}

/**
 * Use the GitLab login for audit and center membership, including Jira-origin requests.
 * @param options Trusted server directory, verified identity and shared Hub catalog.
 * @returns Hub adapter restricted to the intersection of grants and listed repositories.
 */
export function intranetHub(options: IntranetOptions): Hub {
  async function directory() {
    const projects = await options.projects()
    const byId = new Map(projects.map(project => [project.id, project]))
    if (byId.size !== projects.length) throw new Fault('configuration', 503)
    return byId
  }

  async function resolve(access: z.infer<typeof Access>, id: string) {
    const grant = access.projects.find(project => project.id === id)
    const project = (await directory()).get(id)
    if (!project || !grant || grant.gitlabProject !== project.git.gitlabProject) throw new Fault('permission', 403)
    return project
  }

  return {
    catalog: access => options.catalog(access),
    capabilities: access => options.capabilities(access),
    save: (access, entry) => options.save(access, entry),
    async access(request) {
      const parsed = roster.safeParse(await options.members())
      if (!parsed.success) throw new Fault('configuration', 503)
      const members = parsed.data
      for (const source of ['gitlab', 'jira'] as const) {
        if (new Set(members.map(member => member[source].user.toLowerCase())).size !== members.length)
          throw new Fault('configuration', 503)
      }
      let member: z.infer<typeof roster>[number] | undefined
      if (options.authenticate) {
        const identity = await options.authenticate(request)
        if (identity) member = members.find(item => item[identity.source].user === identity.user)
      } else {
        const token = /^Bearer ([!-~]{32,})$/i.exec(request.headers.get('authorization') ?? '')?.[1]
        if (!token) return undefined
        const digest = createHash('sha256').update(token).digest('hex')
        const matches = members.filter(item => item.tokenSha256 === digest)
        if (matches.length > 1) throw new Fault('configuration', 503)
        member = matches[0]
      }
      if (!member) return undefined
      const projects = await directory()
      if (new Set(member.projects.map(item => item.id)).size !== member.projects.length)
        throw new Fault('configuration', 503)
      return Access.parse({
        user: member.gitlab.user, jiraUser: member.jira.user, configure: member.configure,
        projects: member.projects.flatMap((grant) => {
          const project = projects.get(grant.id)
          return project ? [{ ...grant, name: project.name, gitlabProject: project.git.gitlabProject }] : []
        }),
      })
    },
    async project(access, id) {
      return (await resolve(access, id)).git
    },
    async dispatch(access, id, task, signal) {
      const project = await resolve(access, id)
      return dispatchToSuperAgent(project.center, project.proxyToken, access.user, task, signal)
    },
  }
}
