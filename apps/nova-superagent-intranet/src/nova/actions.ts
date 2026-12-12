/** Worker 只提交草案。共享中心审批后才用项目机器人凭据调用平台。 */
import { z } from 'zod'
import { family } from '../kv.ts'
import { key, type Ticket } from '../core/index.ts'
import type { Store } from '../app/store.ts'
import { tool } from '../app/tools/tool.ts'
import { requestPlatform } from './client.ts'
import type { NovaDeployment } from './config.ts'

const id = z.number().int().positive()
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const path = z.string().min(1).max(300).refine(v => !/[\\:\x00-\x1f]/.test(v) && v.split('/').every(s => !!s && s !== '..' && s !== '.' && !/^\.git$/i.test(s)))
const text = z.string().trim().min(1).max(16000)
const issue = z.string().regex(/^[A-Z][A-Z0-9]+-[1-9]\d*$/)
export const Proposal = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('git-commit'), project: id, base: sha, message: text, files: z.array(z.object({
    action: z.enum(['create','update']), file_path: path, content: z.string().max(64000) }).strict()).min(1).max(16) }).strict(),
  z.object({ kind: z.literal('git-mr'), project: id, head: sha, title: text, description: text }).strict(),
  z.object({ kind: z.literal('git-review'), project: id, mr: id, base: sha, start: sha, head: sha, oldPath: path, newPath: path, newLine: id, body: text }).strict(),
  z.object({ kind: z.literal('git-approve'), project: id, mr: id, head: sha }).strict(),
  z.object({ kind: z.literal('jira-transition'), issue, transition: z.string().regex(/^\d+$/), fromStatusId: z.string().regex(/^\d+$/) }).strict(),
  z.object({ kind: z.literal('jira-assign'), issue, username: z.string().min(1).max(160) }).strict(),
  z.object({ kind: z.literal('wiki-append'), space: z.string().regex(/^[\w-]+$/), page: id, version: id, text }).strict(),
])
type Action = z.infer<typeof Proposal>
export interface Draft {
  id: string; ticket: string; branch: string; target: string; action: Action; created: string
  status: 'pending'|'sending'|'done'|'unknown'|'rejected'; by?: string; at?: string; detail?: string
}
export const drafts = family<Draft>('nova:v2:action:')
const short = (s: string) => s.slice(0, 700)
function check(config: NovaDeployment, action: Action) {
  if (!config.center?.actions.includes(action.kind)) throw new Error('此项目没有启用该写操作')
  if ('project' in action && !config.gitlab?.projects.includes(action.project)) throw new Error('GitLab 项目未授权')
  if ('issue' in action && !config.jira?.projects.includes(action.issue.split('-')[0]!)) throw new Error('Jira 项目未授权')
  if ('space' in action && !config.wiki?.spaces.includes(action.space)) throw new Error('Wiki 空间未授权')
}

/** 对同一工作单和完全相同的内容复用原草案，审批总是读取保存的内容。 */
export function propose(store: Store, config: NovaDeployment, ticket: Ticket, action: Action) {
  check(config, action)
  const name = ticket.execution?.name ?? ticket.id
  if (!/^[\w-][\w.-]{0,120}$/.test(name) || name.includes('..') || name.endsWith('.lock')) throw new Error('工作单分支名不可用')
  const target = config.center!.targetBranch
  const branch = 'nova/' + name
  if (target === branch) throw new Error('工作分支不能与目标分支相同')
  const id = key(ticket.id, branch, target, JSON.stringify(action))
  const old = store.get(drafts(id))
  if (old) return { id, status: old.status }
  store.set(drafts(id), { id, ticket:ticket.id, action, branch, target, status:'pending', created:new Date().toISOString() })
  return { id, status:'pending', branch, target }
}

export function proposalTool(store: Store, config: NovaDeployment, ticket: Ticket) {
  return tool({ name:'nova_propose', description:'提交内网平台写入草案，等待人在共享中心批准；git-commit 从目标 SHA 建工作分支并提交，git-mr 使用提交后的 SHA。', schema:Proposal,
    execute:async action => propose(store, config, ticket, action) })
}

const xml = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
async function publish(config: NovaDeployment, draft: Draft) {
  const a = draft.action
  if ('project' in a) {
    const call = (path: string, json?: unknown) => requestPlatform(config.gitlab!, 'projects/'+a.project+'/'+path, { auth:'gitlab', json })
    const branchSha = async (branch: string) => z.object({ commit:z.object({ id:sha }) }).parse(await call('repository/branches/'+encodeURIComponent(branch))).commit.id
    if (a.kind === 'git-commit') {
      if (await branchSha(draft.target) !== a.base) throw new Error('目标分支已更新，请重新生成草案')
      const result = await call('repository/commits', { branch:draft.branch, start_sha:a.base, commit_message:a.message, actions:a.files })
      return z.object({ id:sha }).parse(result).id
    }
    if (a.kind === 'git-mr') {
      if (await branchSha(draft.branch) !== a.head) throw new Error('工作分支已更新，请重新审阅')
      return String(z.object({ iid:id }).parse(await call('merge_requests', { source_branch:draft.branch,target_branch:draft.target,title:a.title,description:a.description })).iid)
    }
    const mr = 'merge_requests/'+a.mr
    if (a.kind === 'git-approve') { await call(mr+'/approve',{ sha:a.head }); return 'MR !'+a.mr }
    await call(mr+'/discussions',{ body:a.body,position:{ position_type:'text',base_sha:a.base,start_sha:a.start,head_sha:a.head,
      old_path:a.oldPath,new_path:a.newPath,new_line:a.newLine } })
    return 'MR !'+a.mr+' '+a.newPath+' L'+a.newLine
  }
  if ('issue' in a) {
    const con = config.jira!, p = 'issue/'+a.issue
    if (a.kind === 'jira-assign') await requestPlatform(con,p+'/assignee',{ method:'PUT',json:{ name:a.username } })
    else {
      const current = z.object({ fields:z.object({ status:z.object({ id:z.string() }) }) }).parse(await requestPlatform(con,p+'?fields=status'))
      if (current.fields.status.id !== a.fromStatusId) throw new Error('Jira 状态已变化')
      await requestPlatform(con,p+'/transitions',{ json:{ transition:{ id:a.transition } } })
    }
    return a.issue
  }
  const p = 'content/'+a.page
  const current = z.object({ type:z.literal('page'),title:z.string(),space:z.object({ key:z.string() }),version:z.object({ number:id }),
    body:z.object({ storage:z.object({ value:z.string() }) }) }).parse(await requestPlatform(config.wiki!,p+'?expand=space,version,body.storage'))
  if (current.space.key!==a.space || current.version.number!==a.version) throw new Error('Wiki 空间或页面版本已变化')
  await requestPlatform(config.wiki!,p,{ method:'PUT',json:{ id:String(a.page),type:'page',title:current.title,version:{ number:a.version+1 },
    body:{ storage:{ representation:'storage',value:current.body.storage.value+'<p>'+xml(a.text).replaceAll('\n','<br/>')+'</p>' } } } })
  return '页面 '+a.page+' v'+(a.version+1)
}

/** 发送前同步持久化，网络结果不明或进程重启均禁止自动重发。 */
export async function decide(store: Store, config: NovaDeployment, id: string, by: string, accept: boolean) {
  const k = drafts(id), d = store.get(k)
  if (!d || d.status !== 'pending') throw new Error('该草案已处理或不存在，请刷新')
  if (accept) check(config,d.action)
  d.status = accept ? 'sending' : 'rejected'; d.by = by; d.at = new Date().toISOString(); store.set(k,d)
  if (!accept) return
  try { d.detail = short(await publish(config,d)); d.status = 'done' }
  catch (error) { d.status='unknown'; d.detail=short(error instanceof Error ? error.message : '无法确认结果') }
  store.set(k,d)
}
