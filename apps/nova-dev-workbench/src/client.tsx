/** 通过官方主面板和侧栏插槽挂载研发工作台。 */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { en, zh, type Text } from './locales.ts'
import { Workbench } from './workbench.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap { novaDevWorkbench: keyof typeof zh }
}

const panel = 'nova-dev-workbench' as MainPanelId
const namespace = 'novaDevWorkbench'

export const inject = ['slots', 'locale']
/** 插件卸载时由官方插槽生命周期移除主面板和侧栏入口。 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(namespace, { en, zh }))
  const t = ctx.locale.bind(namespace)
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, locale: namespace, inject: () => ({}) },
    (props: { t: Text }) => <Workbench t={props.t} />))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    { name: 'sidebar.panellist', id: panel, order: 11, label: () => t('panel'), locale: namespace },
    ({ size }: SidebarPanelIconOwnerProps) =>
      <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3.5" y="7.5" width="17" height="13" rx="2"/><path d="M8 7.5V5a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 1 16 5v2.5M4 12h16m-10 0v2.5h4V12"/>
      </svg>,
  ))
}
