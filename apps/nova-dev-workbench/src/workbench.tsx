/** AI Hub 配置和研发工作单的桌面视图。变更由服务端授权并检查版本。 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { stageRole, workflow } from './workflow.ts'
import { Action, Artifact, Dashboard, Entry, Run, type Scenario, type Team } from './protocol.ts'
import { en, type Text } from './locales.ts'
import style from './workbench.css?raw'

type Tab = 'runs' | Entry['kind']
type Save = (action: Action) => void
const modes = { feature: 'feature', fix: 'fix', review: 'reviewMode' } as const
const response = z.object({ error: z.string() })
const preview = z.object({ preview: Artifact })
const mutation = z.object({ run: Run.optional(), saved: z.literal(true).optional() })

/** 在一个导航页内保留加载、失败以及服务端提交结果。 */
export function Workbench({ t }: { t: Text }) {
  const [data, setData] = useState<Dashboard>()
  const [selected, setSelected] = useState('')
  const [tab, setTab] = useState<Tab>('runs')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef<AbortController>()
  const load = async (action?: Action, onPreview?: (artifact: z.infer<typeof Artifact>) => void) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setNotice('')
    let saved = false
    try {
      if (action) {
        const body = Action.parse(action)
        const reply = await request(controller.signal, body)
        if (action.op === 'inspect') {
          onPreview?.(preview.parse(reply).preview)
          setNotice('imported')
          return
        }
        const result = mutation.parse(reply)
        saved = true
        if (result.run) setSelected(result.run.id)
        setNotice('success')
      }
      setData(Dashboard.parse(await request(controller.signal)))
    } catch (error) {
      if (!controller.signal.aborted)
        setNotice(saved ? 'stale' : error instanceof UiFault ? error.code : error instanceof z.ZodError ? 'invalid' : 'unavailable')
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
  const matches = data?.runs.filter(row => [row.title, row.project, row.issue].some(value =>
    value.toLowerCase().includes(query.trim().toLowerCase())))
  const message = Object.hasOwn(en, notice) ? t(notice as keyof typeof en) : notice ? t('unavailable') : ''
  return <main className="nova-dev">
    <style>{style}</style>
    <div className="nd-wrap">
      <header>
        <div><h1>{t('panel')}</h1><p>{t('intro')}</p></div>
        <div className="nd-actions">
          {data && <small>{t('account')} · {data.access.user}{data.access.jiraUser && ' / ' + data.access.jiraUser}</small>}
          <button onClick={() => { void load() }} disabled={busy}>{t('refresh')}</button>
        </div>
      </header>
      <nav aria-label={t('panel')}>{(['runs', 'role', 'scenario', 'team'] as const).map(value =>
        <button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{t(value)}</button>)}</nav>
      <div className="nd-status" role="status">{busy ? t('loading') : message}</div>
      {data && <fieldset disabled={busy} className="nd-content">{tab === 'runs'
        ? <div className="nd-grid">
          <section className="nd-inbox">
            <button className="nd-primary" onClick={() => setSelected('')} aria-pressed={!selected}>{t('newRun')}</button>
            <input type="search" aria-label={t('search')} placeholder={t('search')} value={query}
              onChange={event => setQuery(event.target.value)} />
            {!matches?.length && <p>{t(data.runs.length ? 'noMatches' : 'noRuns')}</p>}
            <ul>{matches?.map(item => <li key={item.id}><button aria-pressed={selected === item.id}
              onClick={() => setSelected(item.id)}>
              <span>{item.title}</span><small>{item.issue} · {t(item.phase)}</small></button></li>)}</ul>
          </section>
          <section>{run ? <RunPanel key={run.id + ':' + run.revision} run={run} data={data} t={t} save={save} inspect={load} />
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
  const scenarioId = form.kind === 'team' ? form.scenario : undefined
  const scenario = data.catalog.find(row => row.kind === 'scenario' && row.id === scenarioId)
  const mode = scenario?.kind === 'scenario' ? scenario.mode : undefined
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
        {form.kind === 'role' && form.runtimeVersion && <small>{t('runtime')} · {form.runtimeVersion}</small>}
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
          <select required={form.published && (key === 'reviewRole' || (key === 'specRole' ? mode === 'feature' : mode !== 'review'))} value={form[key] ?? ''}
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
  const [request] = useState(() => {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = ((bytes[6] ?? 0) & 15) | 64
    bytes[8] = ((bytes[8] ?? 0) & 63) | 128
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  })
  const teams = data.catalog.flatMap((row) => {
    if (row.kind !== 'team' || !row.published) return []
    return data.catalog.flatMap(item => item.kind === 'scenario' && item.published && item.id === row.scenario ? [{ row, item }] : [])
  })
  const projects = data.access.projects.filter(project => project.develop)
  const selected = teams.find(item => item.row.id === team) ?? (teams.length === 1 ? teams[0] : undefined)
  return <form onSubmit={(event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    save({ op: 'start', request, project: field(form, 'project'), team: field(form, 'team'), title: field(form, 'title'),
      issue: field(form, 'issue'), ...(selected?.item.mode === 'review' ? { mr: Number(field(form, 'mr')) } : {}) })
  }}>
    <h2>{t('newRun')}</h2>
    {!projects.length && <p>{t('noProjects')}</p>}
    {!teams.length && <p>{t('chooseTeam')}</p>}
    <label>{t('project')}<select name="project" required defaultValue={projects.length === 1 ? projects[0]?.id : ''}><option value="">{t('pick')}</option>
      {projects.map(project => <option key={project.id} value={project.id}>{project.name}{project.gitlabProject && ' · #' + project.gitlabProject}</option>)}</select></label>
    <label>{t('team')}<select name="team" required value={selected?.row.id ?? ''} onChange={event => setTeam(event.target.value)}><option value="">{t('pick')}</option>
      {teams.map(({ row, item }) => <option key={row.id} value={row.id}>{row.name} · {t(modes[item.mode])}</option>)}</select></label>
    {selected && <Plan team={selected.row} scenario={selected.item} data={data} t={t} />}
    <label>{t('title')}<input name="title" required maxLength={160} /></label>
    <label>{t('issue')}<input name="issue" required maxLength={160} /></label>
    {selected?.item.mode === 'review' && <label>{t('mr')}<input name="mr" type="number" min={1} required /></label>}
    <button className="nd-primary" disabled={!selected || !projects.length}>{t('start')}</button>
  </form>
}

const stepNames = {
  spec: 'stepSpec', implement: 'stepTest', review: 'stepReview', merge: 'stepMerge', done: 'stepDone',
} as const

function Plan({ team, scenario, data, phase, t }: {
  team: Team
  scenario: Scenario
  data: Dashboard
  phase?: Run['phase']
  t: Text
}) {
  return <ol className="nd-plan" aria-label={t('plan')}>
    {workflow(scenario.mode).map((step) => {
      const id = stageRole(team, step)
      const role = data.catalog.find(entry => entry.kind === 'role' && entry.id === id)
      return <li key={step} aria-current={step === phase ? 'step' : undefined}>
        <span>{t(stepNames[step])}</span>
        {id && <small>{role?.name ?? id}</small>}
      </li>
    })}
  </ol>
}

function specFields(form: FormData) {
  return { change: field(form, 'change'), capability: field(form, 'capability'), commit: field(form, 'commit') }
}

function RunPanel({ run, data, t, save, inspect }: {
  run: Run
  data: Dashboard
  t: Text
  save: Save
  inspect: (action: Action, receive: (artifact: z.infer<typeof Artifact>) => void) => void
}) {
  const { access } = data
  const [acceptance, setAcceptance] = useState(run.artifact?.acceptance.join('\n') ?? '')
  const role = data.catalog.find(entry => entry.kind === 'role' && entry.id === stageRole(run.team, run.phase))
  const ready = role?.kind === 'role' && role.published && role.runtimeVersion && run.roleRevisions[role.id] === role.revision
  const pending = run.dispatch && !run.dispatch.link
  const [rowCount, setRows] = useState(run.artifact?.acceptance.length ?? 1)
  const rights = access.projects.find(project => project.id === run.project)
  const ref = { id: run.id, revision: run.revision }
  const phase = run.phase
  const terminal = phase === 'done' || phase === 'cancelled'
  const help = { spec: 'specHelp', implement: 'implementHelp', review: 'reviewHelp', merge: 'mergeHelp' } as const
  const dispatch = run.phase === 'review' ? rights?.review && run.implementationBy !== access.user : (run.phase === 'spec' || run.phase === 'implement') && rights?.develop
  return <>
    <h2>{run.title}</h2>
    <p>{run.project} · {run.issue} · {run.team.name} r{run.team.revision}</p>
    {run.binding?.profile && <p>{t('profile')} · {run.binding.profile}</p>}
    {run.phase === 'cancelled' && <p>{t('cancelled')}</p>}
    {run.phase !== 'cancelled' && <Plan team={run.team} scenario={run.scenario} phase={run.phase} t={t} data={data} />}
    {!terminal && <p className="nd-guide">{t(help[phase])}</p>}
    {(run.phase === 'implement' || run.phase === 'review') && run.scenario.mode !== 'review' &&
      <p>{t(run.binding?.junit ? 'junit' : 'jobOnly')}</p>}
    <details className="nd-evidence"><summary>{t('commits')} · {run.base.slice(0, 8)}</summary>
      <dl><dt>{t('base')}</dt><dd>{run.base}</dd>
        {run.mr && <><dt>{t('mr')}</dt><dd>!{run.mr}</dd></>}
        {run.head && <><dt>{t('head')}</dt><dd>{run.head}</dd></>}
        {run.merged && <><dt>{t('merged')}</dt><dd>{run.merged}</dd></>}
      </dl></details>
    {run.artifact && <p><code>openspec/changes/{run.artifact.change}</code> · {run.specBy}</p>}
    {run.red && <p>{t('redJob')} {run.red.job} · {run.red.reason}</p>}
    {run.coverage && <ul>{run.coverage.map(row => <li key={row.scenario}>{row.scenario} · {row.test} · #{row.job}</li>)}</ul>}
    {run.reviewNote && <p>{run.reviewBy} · {run.reviewNote}</p>}
    {run.dispatch?.link && /^https:\/\//i.test(run.dispatch.link) && <a href={run.dispatch.link} target="_blank" rel="noreferrer">{t('ticket')}</a>}
    {pending && <p role="alert">{t('pending')} · {run.dispatch?.actor}</p>}
    {dispatch && !ready && !run.dispatch?.link && <p>{t(role?.kind === 'role' && !role.runtimeVersion ? 'localOnly' : 'role_changed')}</p>}
    {dispatch && ready && !run.dispatch?.link && (!pending || run.dispatch?.actor === access.user) && <button className="nd-primary" onClick={() => save({ op: 'dispatch', ...ref })}>{t(run.dispatch ? 'dispatchPending' : 'dispatch')}</button>}
    <fieldset disabled={Boolean(pending)}>
      {run.phase === 'spec' && rights?.approve && <form onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        const spec = specFields(form)
        save({ op: 'spec', ...ref, artifact: { ...spec, acceptance: acceptance.split(/\r?\n/).map(row => row.trim()).filter(Boolean) } })
      }}>
        <label>{t('change')}<input name="change" required defaultValue={run.artifact?.change}/></label>
        <label>{t('capability')}<input name="capability" required defaultValue={run.artifact?.capability}/></label>
        <label>{t('specCommit')}<input name="commit" required defaultValue={run.artifact?.commit}/></label>
        <button type="button" value="inspect" onClick={(event) => {
          const form = event.currentTarget.form
          if (!form) return
          inspect({ op: 'inspect', ...ref, spec: specFields(new FormData(form)) },
            result => setAcceptance(result.acceptance.join('\n')))
        }}>{t('inspect')}</button>
        <label>{t('acceptance')}<textarea name="acceptance" rows={4} required value={acceptance}
          onChange={event => setAcceptance(event.target.value)}/></label>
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
        {run.dispatch?.link && <p>{t('cancelHint')}</p>}
        <label>{t('note')}<input name="note" required /></label>
        <div className="nd-actions">
          {(run.phase === 'review' || run.phase === 'merge' || (run.phase === 'implement' && run.scenario.mode === 'feature')) && (rights?.review || rights?.approve) && <button value="reopen">{t('reopen')}</button>}
          {(rights?.approve || run.creator === access.user) && <button value="cancel">{t('cancel')}</button>}
        </div>
      </form>}
    </fieldset>
    <details><summary>{t('activity')}</summary>
      <ol>{run.history.map((entry, index) => <li key={index}>{new Date(entry.at).toLocaleString()} · {entry.by} · {entry.op}{entry.note && (entry.op === 'dispatch' && /^https:\/\//i.test(entry.note) ? <> · <a href={entry.note} target="_blank" rel="noreferrer">{t('ticket')}</a></> : ' · ' + entry.note)}</li>)}</ol>
    </details>
  </>
}
