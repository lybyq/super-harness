/** Nova 桌面人工派单使用官方面板的弹窗、路由和错误反馈。 */
import { useState } from 'react'
import { Button, Modal } from './controls.tsx'
import { useAction, usePanel, usePanelData } from './provider.tsx'
import { errorText } from './text.ts'

/** 从 AI Hub 选角色，把用户输入提交给官方评估流程。 */
export function NovaIntake() {
  const { call, navigate, notify, t } = usePanel()
  const { state } = usePanelData()
  const [open, setOpen] = useState(false)
  const [id, setId] = useState('')
  const [task, setTask] = useState('')
  const [role, setRole] = useState('')
  const [roles, setRoles] = useState<{ id: string; name?: string | undefined }[]>([])
  const action = useAction(async () => {
    const result = await call('POST nova/submit', { body: { id, task, ...(role.startsWith('scenario:') ? { scenario:role.slice(9) } : role ? { role } : {}) } })
    setOpen(false); setTask(''); setRole(''); setId('')
    navigate({ page: 'trigger', id: result.thread, query: { trigger: result.trigger } })
  })
  if (!state?.nova) return null
  return <>
    {state.portal && <a href={state.portal} target="_blank" rel="noreferrer">{t('novaCenter')}</a>}
    <Button variant="outline" size="sm" onClick={() => {
      if (!id) setId(crypto.randomUUID())
      setOpen(true)
      void call('GET nova/roles', {}).then(result => setRoles(result.roles), failure => notify(errorText(failure)))
    }}>{t('novaTask')}</Button>
    <Modal open={open} onClose={() => { if (!action.busy) setOpen(false) }} title={t('novaTask')} closeLabel={t('close')}
      footer={<Button variant="primary" disabled={action.busy || !task.trim()} onClick={() => void action.run()}>{t('novaTaskSubmit')}</Button>}>
      <div className="dt-form">
        <label className="dt-field"><span>{t('novaTaskBody')}</span>
          <textarea className="dt-input" rows={5} maxLength={8000} value={task} onChange={event => setTask(event.target.value)} />
        </label>
        <label className="dt-field"><span>{t('novaTaskRole')}</span>
          <select className="dt-input" value={role} onChange={event => setRole(event.target.value)}>
            <option value="">{t('novaTaskDefaultRole')}</option>
            {state.scenarios?.map(item => <option key={'scenario:'+item.id} value={'scenario:'+item.id}>{item.name}</option>)}
            {roles.map(item => <option key={item.id} value={item.id}>{item.name ?? item.id}</option>)}
          </select>
        </label>
      </div>
    </Modal>
  </>
}
