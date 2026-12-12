// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { apply } from '../src/client.tsx'
import { Workbench } from '../src/workbench.tsx'
import { zh } from '../src/locales.ts'
import { Context } from '@deepseek-ai/cordis'

afterEach(() => vi.unstubAllGlobals())

it('用 Cordis 注册独立侧栏入口，并按 Hub 权限显示配置', async () => {
  const registered: object[] = []
  const context = new Context()
  const bindings = {
    locale: { register: vi.fn(), bind: () => (key: keyof typeof zh) => zh[key] },
    slots: { inject: (_name: string, bind: () => void) => bind(), register: (value: object) => registered.push(value) },
  }
  for (const [name, service] of Object.entries(bindings)) context.reflect.provide(name, service)
  await context.plugin(apply)
  expect(registered).toMatchObject([
    { name: 'main', key: 'nova-dev-workbench' }, { name: 'sidebar.panellist', id: 'nova-dev-workbench' },
  ])

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    access: { user: 'readonly', configure: false, projects: [] }, capabilities: [], runs: [],
    catalog: [{ kind: 'role', id: 'spec', name: '需求分析', revision: 1, published: true, instructions: '写规格', capabilities: [] }],
  })))
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  try {
    await act(async () => { root.render(<Workbench t={key => zh[key]} />) })
    expect(node.querySelector('h1')?.textContent).toBe('研发工作台')
    const roles = [...node.querySelectorAll('nav button')].find(button => button.textContent === '角色') as HTMLButtonElement
    await act(async () => { roles.click() })
    expect(node.textContent).toContain('需求分析')
    expect(node.textContent).toContain(zh.permissions)
    expect(node.querySelector('button[type="submit"]')?.closest('fieldset')?.disabled).toBe(true)
  } finally {
    await act(async () => { root.unmount() })
    node.remove()
  }
})


it('展示名单项目、阶段角色和 GitLab 场景预览，预览不触发审批', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const revision = 1
  const published = true
  const role = { kind: 'role', name: '分析师', id: 'analyst', revision, published, capabilities: [], instructions: '分析' }
  const scenario = { kind: 'scenario', name: '开发', id: 'dev', mode: 'feature', instructions: '实施', revision, published }
  const team = { kind: 'team', name: '交付组', id: 'delivery', specRole: 'analyst', scenario: 'dev', reviewRole: 'analyst', revision, published }
  const run = {
    id: randomUUID(), request: randomUUID(), revision, team, scenario, title: '订单导出',
    issue: 'ORDER-1', phase: 'spec', base: '1'.repeat(40), project: 'orders', creator: 'alice',
    roleRevisions: { analyst: 1 }, history: [],
  }
  const operations: string[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    if (init.body) {
      const input = JSON.parse(String(init.body))
      operations.push(input.op)
      return Response.json({ preview: { ...input.spec, acceptance: ['仅导出筛选范围'] } })
    }
    return Response.json({
      access: { user: 'alice', jiraUser: 'jira-alice', configure: false, projects: [
        { id: 'orders', name: '订单', gitlabProject: 5, develop: true, approve: true, review: false },
      ] },
      catalog: [role, team, scenario], capabilities: [], runs: [run],
    })
  })
  const node = document.createElement('div')
  document.body.append(node)
  const root = createRoot(node)
  try {
    await act(async () => { root.render(<Workbench t={key => zh[key]} />) })
    expect(node.textContent).toContain('jira-alice')
    expect(node.querySelector('select[name=project]')?.textContent).toContain('#5')
    expect(node.querySelector('.nd-plan')?.textContent).toContain('分析师')
    const item = node.querySelector<HTMLButtonElement>('li button')
    await act(async () => { item?.click() })
    expect(node.querySelector('[aria-current=step]')?.textContent).toContain(zh.stepSpec)
    for (const [key, value] of Object.entries({ change: 'export', capability: 'orders', commit: run.base })) {
      const input = node.querySelector<HTMLInputElement>('input[name=' + key + ']')
      if (!input) throw new Error(key)
      input.value = value
    }
    await act(async () => { node.querySelector<HTMLButtonElement>('button[value=inspect]')?.click() })
    expect(operations).toEqual(['inspect'])
    expect(node.querySelector<HTMLTextAreaElement>('textarea[name=acceptance]')?.value).toBe('仅导出筛选范围')
  } finally {
    await act(async () => { root.unmount() })
    node.remove()
  }
})
