/** 内网事件入站标识、项目授权与平台回写的回归测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NovaConfig } from '../src/nova/config.ts'
import { gitlabAdapter, jiraAdapter } from '../src/nova/platforms.ts'
import { hubRoles } from '../src/nova/client.ts'

const config = NovaConfig.parse({
  repository: 'nova/demo',
  hub: { url: 'http://127.0.0.1:3200/api/v1' },
  gitlab: { url: 'https://gitlab.example.internal/api/v4', projects: [12], webhookEnv: 'GITLAB_TOKEN', robotIds: ['90'] },
  jira: { url: 'https://jira.example.internal/rest/api/2', projects: ['NOVA'], webhookEnv: 'JIRA_TOKEN' },
})

const note = { object_kind: 'note', project: { id: 12 }, user: { id: 7 }, merge_request: { iid: 4 },
  object_attributes: { id: 10, note: '@nova-agent 检查', created_at: '2026-12-05T10:00:00Z' } }

afterEach(() => vi.unstubAllGlobals())

describe('内网来源', () => {
  it('同一 GitLab 事件重送保留同一 ID，不接收机器人与未授权项目', () => {
    const provider = gitlabAdapter(config.gitlab!)
    const headers = { 'idempotency-key': 'fixture-key' }
    const first = provider.decode(note, headers)
    expect(first?.trigger).toMatchObject({
      threads: [{ source: 'gitlab', id: '12/merge-request/4' }], addressed: 'mention', actor: { id: '7' },
    })
    expect(first?.trigger.id).toBe(provider.decode(note, headers)?.trigger.id)
    expect(provider.decode({ ...note, user: { id: 90 } }, headers)).toBeUndefined()
    expect(provider.decode({ ...note, project: { id: 1 } }, headers)).toBeUndefined()
  })

  it('Jira 以源账号和对象 ID 建立确定的讨论串', () => {
    const provider = jiraAdapter(config.jira!)
    const trigger = provider.decode({ webhookEvent: 'comment_created', timestamp: 1780000000000,
      user: { key: 'dev' }, comment: { id: '5', body: '@nova-agent 请分析' },
      issue: { key: 'NOVA-8', fields: { project: { key: 'NOVA' }, summary: 'Regression' } } }, {})?.trigger
    expect(trigger).toMatchObject({ addressed: 'mention', actor: { id: 'dev' }, threads: [{ source: 'jira', id: 'NOVA/issue/NOVA-8' }] })
    expect(() => provider.read('NOVA', 'ORG-7', 'issue')).toThrow('范围不匹配')
  })

  it('同一个 GitLab 回写收据重复执行时只发一条评论', async () => {
    const notes: { body: string }[] = []
    const fetch = vi.fn(async (_url: URL, options: RequestInit) => {
      if (options.method === 'POST') notes.push(JSON.parse(String(options.body)))
      return Response.json(notes)
    })
    vi.stubGlobal('fetch', fetch)
    const provider = gitlabAdapter(config.gitlab!)
    await provider.post('12', '4', 'merge-request', '已核对', 'receipt-1')
    await provider.post('12', '4', 'merge-request', '已核对', 'receipt-1')
    expect(notes).toHaveLength(1)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('AI Hub 只返回发布版本，并保留工作单可固定的版本号', async () => {
    vi.stubGlobal('fetch', async () => Response.json([
      { id: 'draft', displayName: '草稿', published: false, versions: [] },
      { id: 'qa', displayName: '测试', published: true, versions: [{ version: '3.0', published: true }] },
    ]))
    expect(await hubRoles(config.hub)).toEqual([{ id: 'qa', name: '测试', version: '3.0' }])
  })
})
