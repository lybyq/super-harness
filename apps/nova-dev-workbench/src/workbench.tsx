/** AI Hub 配置和研发工作单的桌面视图。变更由服务端授权并检查版本。 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { Action, Dashboard, Entry, Run, type Access } from './protocol.ts'
import { en, type Text } from './locales.ts'
import style from './workbench.css?raw'

type Tab = 'runs' | Entry['kind']
type Save = (action: Action) => void
const modes = { feature: 'feature', fix: 'fix', review: 'reviewMode' } as const
const response = z.object({ error: z.string() })
const mutation = z.object({ run: Run.optional(), saved: z.literal(true).optional() })

/** 在一个导航页内保留加载、失败以及服务端提交结果。 */
export function Workbench({ t }: { t: Text }) {
  const [data, setData] = useState<Dashboard>()
  const [selected, setSelected] = useState('')
  const [tab, setTab] = useState<Tab>('runs')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef<AbortController>()
  const load = async (action?: Action) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setNotice('')
    try {
      if (action) {
        const body = Action.parse(action)
        const result = mutation.parse(await request(controller.signal, body))
        if (result.run) setSelected(result.run.id)
        setNotice('success')
      }
      setData(Dashboard.parse(await request(controller.signal)))
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(error instanceof UiFault ? error.code : error instanceof z.ZodError ? 'invalid' : 'unavailable')
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }
  useEffect(() => {
    void load()
    return () => {
      pending.current?.abort()
      pending.current = undefined
    }
  }, [])
  const save: Save = (action) => { void load(action) }
  const run = data?.runs.find(row => row.id === selected)
  const message = notice in en ? t(notice as keyof typeof en) : notice ? t('unavailable') : ''
  return <main className="nova-dev">
    <style>{style}</style>
    <div className="nd-wrap">
      <header><div><h1>{t('panel')}</h1><p>{t('intro')}</p></div><button onClick={() => { void load() }} disabled={busy}>{t('refresh')}</button></header>
      <nav aria-label={t('panel')}>{(['runs', 'role', 'scenario', 'team'] as const).map(value =>
        <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{t(value)}</button>)}</nav>
      <div className="nd-status" role="status">{busy ? t('loading') : message}</div>
      {data && <fieldset disabled={busy} className="nd-content">{tab === 'runs'
        ? <div className="nd-grid">
          <section><h2>{t('runs')}</h2>
            <button onClick={() => setSelected('')} aria-pressed={!selected}>{t('newRun')}</button>
            {data.runs.length === 0 && <p>{t('noRuns')}</p>}
            <ul>{data.runs.map(item => <li key={item.id}><button aria-pressed={selected === item.id}
              onClick={() => setSelected(item.id)}><span>{item.title}</span><small>{item.project} · {t(item.phase)}</small></button></li>)}</ul>
          </section>
          <section>{run ? <RunPanel key={run.id + ':' + run.revision} run={run} access={data.access} t={t} save={save} />
            : <StartPanel t={t} data={data} save={save} />}</section>
        </div>
        : <CatalogEditor key={tab} kind={tab} data={data} t={t} save={save} />}
      </fieldset>}
    </div>
  </main>
}

class UiFault extends Error {
  constructor(readonly code: string) { super(code) }
}

async function request(signal: AbortSignal, input?: Action): Promise<unknown> {
  const reply = await fetch('api/nova-dev-workbench', { signal, credentials: 'same-origin', cache: 'no-store',
    ...(input ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) } : {}),
  })
  const body: unknown = await reply.json()
  if (!reply.ok) throw new UiFault(response.safeParse(body).data?.error ?? 'unavailable')
  return body
}

function empty(kind: Entry['kind']): Entry {
  const common = { id: '', name: '', revision: 0, published: false }
  switch (kind) {
    case 'role': return { ...common, kind, capabilities: [], instructions: '' }
    case 'scenario': return { ...common, kind, mode: 'feature', instructions: '' }
    case 'team': return { ...common, kind, scenario: '', reviewRole: '' }
  }
}

function CatalogEditor({ kind, data, t, save }: { kind: Entry['kind']; data: Dashboard; t: Text; save: Save }) {
  const [form, setForm] = useState<Entry>(() => empty(kind))
  const items = data.catalog.filter(row => row.kind === kind)
  const current = items.find(row => row.id === form.id)
  const editable = data.access.configure
  const options = (type: 'role' | 'scenario') => data.catalog.filter(item => item.kind === type && item.published)
    .map(item => <option key={item.id} value={item.id}>{item.name}</option>)
  const submit = (event: FormEvent) => { event.preventDefault(); save({ op: 'save', entry: form }) }
  return <div className="nd-grid">
    <section><h2>{t(kind)}</h2>
      {editable && <button onClick={() => setForm(empty(kind))}>{t('newEntry')}</button>}
      {!items.length && <p>{t('noEntries')}</p>}
      <ul>{items.map(item => <li key={item.id}><button aria-pressed={form.id === item.id} onClick={() => setForm(item)}>
        <span>{item.name}</span><small>{item.id} · {t(item.published ? 'published' : 'draft')} · r{item.revision}</small>
      </button></li>)}</ul>
    </section>
    <section><form onSubmit={submit}>
      {!editable && <p>{t('permissions')}</p>}
      <fieldset disabled={!editable}>
        <label>{t('id')}<input required value={form.id} readOnly={form.revision > 0}
          onChange={event => setForm({ ...form, id: event.target.value })} /></label>
        <label>{t('name')}<input required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
        {form.kind !== 'team' && <label>{t('instructions')}<textarea required rows={5} value={form.instructions}
          onChange={event => setForm({ ...form, instructions: event.target.value })} /></label>}
        {form.kind === 'role' && <fieldset><legend>{t('capabilities')}</legend>
          {data.capabilities.map(item => <label className="nd-check" key={item.id}><input type="checkbox" checked={form.capabilities.includes(item.id)}
            onChange={event => setForm({ ...form, capabilities: event.target.checked
              ? [...form.capabilities, item.id] : form.capabilities.filter(id => id !== item.id) })} />{item.name}</label>)}
        </fieldset>}
        {form.kind === 'scenario' && <label>{t('mode')}<select value={form.mode}
          onChange={(event) => { const value = event.target.value; if (value === 'feature' || value === 'fix' || value === 'review') setForm({ ...form, mode: value }) }}>
          {Object.entries(modes).map(([id, key]) => <option key={id} value={id}>{t(key)}</option>)}</select></label>}
        {form.kind === 'team' && <><label>{t('scenario')}<select required value={form.scenario}
          onChange={event => setForm({ ...form, scenario: event.target.value })}>
          <option value="">{t('pick')}</option>{options('scenario')}</select></label>
        {(['specRole', 'implementRole', 'reviewRole'] as const).map(key => <label key={key}>{t(key)}
          <select required={key === 'reviewRole'} value={form[key] ?? ''}
            onChange={event => setForm({ ...form, [key]: event.target.value || (key === 'reviewRole' ? '' : undefined) })}>
            <option value="">{t('pick')}</option>{options('role')}</select></label>)}</>}
        <label className="nd-check"><input type="checkbox" checked={form.published}
          onChange={event => setForm({ ...form, published: event.target.checked })}/>{t('published')}</label>
        {current && current.revision !== form.revision
          ? <button type="button" onClick={() => setForm(current)}>{t('refresh')} · r{current.revision}</button>
          : <button className="nd-primary" type="submit">{t('save')}</button>}
      </fieldset>
    </form></section>
  </div>
}

const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim()
function StartPanel({ data, t, save }: { data: Dashboard; t: Text; save: Save }) {
  const [team, setTeam] = useState('')
  const id = useRef(crypto.randomUUID())
  const teams = data.catalog.flatMap((row) => {
    if (row.kind !== 'team' || !row.published) return []
    return data.catalog.flatMap(item => item.kind === 'scenario' && item.published && item.id === row.scenario ? [{ row, item }] : [])
  })
  const projects = data.access.projects.filter(project => project.develop)
  const selected = teams.find(item => item.row.id === team)
  return <form onSubmit={(event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    save({ op: 'start', request: id.current, project: field(form, 'project'), team, title: field(form, 'title'),
      issue: field(form, 'issue'), ...(selected?.item.mode === 'review' ? { mr: Number(field(form, 'mr')) } : {}) })
  }}>
    <h2>{t('newRun')}</h2>
    {!teams.length && <p>{t('chooseTeam')}</p>}
    <label>{t('project')}<select name="project" required><option value="">{t('pick')}</option>
      {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
    <label>{t('team')}<select required value={team} onChange={event => setTeam(event.target.value)}><option value="">{t('pick')}</option>
      {teams.map(({ row, item }) => <option key={row.id} value={row.id}>{row.name} · {t(modes[item.mode])}</option>)}</select></label>
    <label>{t('title')}<input name="title" required maxLength={160} /></label>
    <label>{t('issue')}<input name="issue" required maxLength={160} /></label>
    {selected?.item.mode === 'review' && <label>{t('mr')}<input name="mr" type="number" min={1} required /></label>}
    <button className="nd-primary" disabled={!selected || !projects.length}>{t('start')}</button>
  </form>
}

function RunPanel({ run, access, t, save }: { run: Run; access: Access; t: Text; save: Save }) {
  const [rowCount, setRows] = useState(run.artifact?.acceptance.length ?? 1)
  const rights = access.projects.find(project => project.id === run.project)
  const ref = { id: run.id, revision: run.revision }
  const terminal = run.phase === 'done' || run.phase === 'cancelled'
  const dispatch = run.phase === 'review' ? rights?.review : (run.phase === 'spec' || run.phase === 'implement') && rights?.develop
  return <>
    <h2>{run.title}</h2>
    <p>{run.project} · {run.issue} · {run.team.name} r{run.team.revision}</p>
    <dl><dt>{t('stage')}</dt><dd>{t(run.phase)}</dd><dt>{t('base')}</dt><dd>{run.base}</dd>
      {run.mr && <><dt>{t('mr')}</dt><dd>!{run.mr}</dd></>}
      {run.head && <><dt>{t('head')}</dt><dd>{run.head}</dd></>}
      {run.merged && <><dt>{t('merged')}</dt><dd>{run.merged}</dd></>}
    </dl>
    {run.artifact && <p><code>openspec/changes/{run.artifact.change}</code> · {run.specBy}</p>}
    {run.red && <p>{t('redJob')} {run.red.job} · {run.red.reason}</p>}
    {run.coverage && <ul>{run.coverage.map(row => <li key={row.scenario}>{row.scenario} · {row.test} · #{row.job}</li>)}</ul>}
    {run.reviewNote && <p>{run.reviewBy} · {run.reviewNote}</p>}
    {run.dispatch?.link && /^https:\/\//i.test(run.dispatch.link) && <a href={run.dispatch.link} target="_blank" rel="noreferrer">{t('ticket')}</a>}
    {dispatch && !run.dispatch?.link && <button onClick={() => save({ op: 'dispatch', ...ref })}>{t(run.dispatch ? 'dispatchPending' : 'dispatch')}</button>}
    {run.phase === 'spec' && rights?.approve && <form onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      save({ op: 'spec', ...ref, artifact: { change: field(form, 'change'), capability: field(form, 'capability'),
        commit: field(form, 'commit'), acceptance: field(form, 'acceptance').split(/\r?\n/).map(row => row.trim()).filter(Boolean) } })
    }}>
      <label>{t('change')}<input name="change" required defaultValue={run.artifact?.change}/></label>
      <label>{t('capability')}<input name="capability" required defaultValue={run.artifact?.capability}/></label>
      <label>{t('specCommit')}<input name="commit" required defaultValue={run.artifact?.commit}/></label>
      <label>{t('acceptance')}<textarea name="acceptance" rows={4} required defaultValue={run.artifact?.acceptance.join('\n')}/></label>
      <button className="nd-primary">{t('confirmSpec')}</button>
    </form>}
    {run.phase === 'implement' && rights?.develop && <form onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      save({ op: 'implementation', ...ref, mr: Number(field(form, 'mr')),
        red: { job: Number(field(form, 'redJob')), reason: field(form, 'redReason') },
        coverage: Array.from({ length: rowCount }, (_, index) => ({ scenario: field(form, 'case' + index),
          test: field(form, 'test' + index), job: Number(field(form, 'green' + index)) })) })
    }}>
      <label>{t('mr')}<input name="mr" type="number" min={1} required defaultValue={run.mr} /></label>
      <label>{t('redJob')}<input name="redJob" type="number" min={1} required /></label>
      <label>{t('redReason')}<input name="redReason" required /></label>
      {Array.from({ length: rowCount }, (_, index) => <fieldset key={index}>
        <label>{t('acceptance')}<input name={'case' + index} required readOnly={Boolean(run.artifact)} defaultValue={run.artifact?.acceptance[index]} /></label>
        <label>{t('test')}<input name={'test' + index} required /></label>
        <label>{t('greenJob')}<input name={'green' + index} type="number" min={1} required /></label>
      </fieldset>)}
      {!run.artifact && rowCount < 24 && <button type="button" onClick={() => setRows(rowCount + 1)}>{t('addTest')}</button>}
      <button className="nd-primary">{t('submitImplementation')}</button>
    </form>}
    {run.phase === 'review' && rights?.review && run.implementationBy !== access.user && <form onSubmit={(event) => {
      event.preventDefault()
      save({ op: 'review', ...ref, note: field(new FormData(event.currentTarget), 'note') })
    }}><label>{t('reviewNote')}<textarea name="note" required /></label><button className="nd-primary">{t('accept')}</button></form>}
    {run.phase === 'merge' && rights?.approve && <button className="nd-primary" onClick={() => save({ op: 'complete', ...ref })}>{t('complete')}</button>}
    {!terminal && (rights?.approve || rights?.review || run.creator === access.user) && <form onSubmit={(event) => {
      event.preventDefault()
      const submitter = 'submitter' in event.nativeEvent ? event.nativeEvent.submitter : null
      if (!(submitter instanceof HTMLButtonElement)) return
      save({ op: submitter.value === 'reopen' ? 'reopen' : 'cancel', ...ref, note: field(new FormData(event.currentTarget), 'note') })
    }}>
      <label>{t('note')}<input name="note" required /></label>
      <div className="nd-actions">
        {(run.phase === 'review' || run.phase === 'merge' || (run.phase === 'implement' && run.scenario.mode === 'feature')) && (rights?.review || rights?.approve) && <button value="reopen">{t('reopen')}</button>}
        {(rights?.approve || run.creator === access.user) && <button value="cancel">{t('cancel')}</button>}
      </div>
    </form>}
    <details><summary>{t('activity')}</summary>
      <ol>{run.history.map((entry, index) => <li key={index}>{new Date(entry.at).toLocaleString()} · {entry.by} · {entry.op}{entry.note && (entry.op === 'dispatch' && /^https:\/\//i.test(entry.note) ? <> · <a href={entry.note} target="_blank" rel="noreferrer">{t('ticket')}</a></> : ' · ' + entry.note)}</li>)}</ol>
    </details>
  </>
}
