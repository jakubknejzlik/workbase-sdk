import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, FormDialog } from '@workbasehq/ui'
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@workbasehq/ui/components/ui/tooltip'
import { useEntityTranslation } from './entity-translation'
import { importDefinition, autoMapping, normalizeImport, type ImportDefinition, type ImportMapping, type ImportMode } from './import-model'
import { ImportController, type ImportAuthority } from './import-controller'
import { IMPORT_LIMITS, ImportError, parseImportFile, resultCsv, type CsvFile } from './import-csv'
import type { Capabilities, Model, ReadQuery, Result } from './read'
import type { WriteRequest } from './write-screens'

interface Props {
  model: Model; caps: Capabilities; entity: string; orgId: string; blocked?: boolean
  authority: ImportAuthority; request: (query: ReadQuery) => Promise<Result>; write: WriteRequest
  onDenied?: () => void; settled: () => void | Promise<void>
}
function download(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = filename
  document.body.append(anchor); anchor.click()
  setTimeout(() => { anchor.remove(); URL.revokeObjectURL(url) }, 0)
}
export function GeneratedImport(props: Props) {
  const { t } = useEntityTranslation(props.entity)
  const definition = importDefinition(props.model, props.caps, props.entity, name => t(`field_${name}`))
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const scope = props.authority.current()
  useEffect(() => { if (!scope) setOpen(false) }, [scope])
  useLayoutEffect(() => {
    const button = trigger.current, actions = button?.closest<HTMLElement>('[data-resource-actions]')
    if (!button || !actions) return
    // Measure the full controls before collapsing. The parent owns a full-width
    // mobile row; observing it also handles sidebar and viewport resizing.
    const measure = () => {
      button.removeAttribute('data-import-compact')
      if (!matchMedia('(width < 768px)').matches) return
      const controls = Array.from(actions.children).filter(element => element.getBoundingClientRect().width > 0)
      const needed = controls.reduce((width, element) => width + element.getBoundingClientRect().width, 0)
        + Math.max(0, controls.length - 1) * parseFloat(getComputedStyle(actions).columnGap)
      button.toggleAttribute('data-import-compact', needed > actions.clientWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(actions)
    const content = new MutationObserver(measure)
    content.observe(actions, { childList: true, subtree: true, characterData: true })
    window.addEventListener('resize', measure)
    document.fonts?.addEventListener('loadingdone', measure)
    return () => { observer.disconnect(); content.disconnect(); window.removeEventListener('resize', measure); document.fonts?.removeEventListener('loadingdone', measure) }
  }, [!!definition])
  if (!definition) return null
  return <>
    <TooltipProvider><Tooltip><TooltipTrigger asChild>
      <Button ref={trigger} variant="outline" aria-label={t('importAction')} className="list-import-trigger" disabled={props.blocked || !scope || props.authority.pending?.()} onClick={() => { if (!props.authority.pending?.()) setOpen(true) }}>
        <svg aria-hidden="true" data-import-icon="upload" className="mr-2 size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5" /></svg><span>{t('importAction')}</span>
      </Button>
    </TooltipTrigger><TooltipContent className="md:hidden">{t('importAction')}</TooltipContent></Tooltip></TooltipProvider>
    {open && scope && <ImportWizard key={scope} {...props} definition={definition} close={() => setOpen(false)} restoreFocus={() => trigger.current?.focus()} />}
  </>
}
function ImportWizard(props: Props & { definition: ImportDefinition; close: () => void; restoreFocus: () => void }) {
  const { t } = useEntityTranslation(props.entity)
  const scopeAtOpen = useRef(props.authority.current())
  const latest = useRef(props); latest.current = props
  const [mode, setMode] = useState<ImportMode>(props.definition.modes[0])
  const [delimiter, setDelimiter] = useState<'auto' | ',' | ';'>('auto')
  const [source, setSource] = useState<{ bytes: Uint8Array; name: string }>()
  const [file, setFile] = useState<CsvFile>()
  const [mapping, setMapping] = useState<ImportMapping>([])
  const [step, setStep] = useState<'choose' | 'mapping' | 'preview' | 'confirm' | 'result'>('choose')
  const [error, setError] = useState<string>()
  const [errorLine, setErrorLine] = useState<number>()
  const [controller, setController] = useState<ImportController>()
  const controllerRef = useRef<ImportController | undefined>(undefined)
  const generation = useRef(0)
  const mounted = useRef(true)
  const [, render] = useState(0)
  const [skip, setSkip] = useState(false)
  const [page, setPage] = useState(0)
  const [stopPrompt, setStopPrompt] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const globalError = useRef<HTMLParagraphElement>(null)
  const prefix = useId()
  const [focusTarget, setFocusTarget] = useState<{ id: string }>()
  const issueId = (record: number, index: number) => `${prefix}-record-${record}-issue-${index}`
  const busy = controller?.settling || controller?.phase === 'validating' || controller?.phase === 'confirming' || controller?.phase === 'running'
  const rows = controller?.rows ?? [], counts = controller?.counts
  const runningView = step === 'result' || !!controller && ['running', 'paused', 'stopped', 'completed'].includes(controller.phase)
  const phaseText = controller?.settling && controller.phase === 'completed' ? 'running' : controller?.phase === 'completed' && (counts?.rejected ?? 0) > 0 ? 'partial' : controller?.phase
  // `step` turns to 'result' only after the closing list refresh. The running view is already shown by then,
  // so that change alone must not take focus from a control the user has reached.
  const headingState = runningView ? phaseText : step
  useEffect(() => { if (error) globalError.current?.focus(); else heading.current?.focus() }, [headingState, error, controller?.phase, stopPrompt])
  useEffect(() => {
    if (!focusTarget) return
    const target = document.getElementById(focusTarget.id)
    if (target) { target.focus(); setFocusTarget(undefined) }
  }, [focusTarget, page, controller?.phase])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; controllerRef.current?.discard() } }, [])
  const explain = (code: string) => t(`importError_${code}`, { defaultValue: t('importError_request') })
  const fail = (failure: unknown) => { if (mounted.current) { if (failure instanceof ImportError && failure.code === 'authority') props.close(); else { setError(failure instanceof ImportError ? failure.code : 'request'); setErrorLine(failure instanceof ImportError ? failure.line : undefined) } } }
  function invalidate() {
    generation.current++; controllerRef.current?.discard(); controllerRef.current = undefined
    setController(undefined); setSkip(false); setPage(0); setError(undefined); setErrorLine(undefined); setFocusTarget(undefined)
  }
  async function parse(bytes: Uint8Array, separator = delimiter) {
    invalidate()
    const token = generation.current
    try { const parsed = await parseImportFile(bytes, separator); if (!mounted.current || token !== generation.current) return; setFile(parsed); setMapping(autoMapping(parsed, props.definition)); setStep('mapping') }
    catch (failure) { if (mounted.current && token === generation.current) { setFile(undefined); setStep('choose'); fail(failure) } }
  }
  async function validate() {
    invalidate()
    const token = generation.current
    try {
      if (!file) return
      const rows = normalizeImport(file, mapping, props.definition, mode)
      const next = new ImportController(props.definition, rows, {
        current: () => { const scope = latest.current.authority.current(); return scope === scopeAtOpen.current ? scope : undefined }, pending: () => latest.current.authority.pending?.() ?? false, refresh: beforeSend => latest.current.authority.refresh(beforeSend),
        request: query => latest.current.request(query), write: (...args) => latest.current.write(...args),
        rootLimit: props.model.limits.root,
        inputBytes: props.model.limits.inputBytes,
        changed: () => { if (mounted.current && token === generation.current) { if (next.phase === 'discarded') props.close(); else render(value => value + 1) } },
        settled: () => latest.current.settled(), onDenied: () => latest.current.onDenied?.(),
      }, file.fileByteHash)
      controllerRef.current = next; setController(next); setStep('preview')
      await next.prepare()
      if (mounted.current && token === generation.current) {
        const first = next.rows.findIndex(row => row.issues.length)
        if (first >= 0) { setPage(Math.floor(first / 25)); setFocusTarget({ id: issueId(next.rows[first].recordNumber, 0) }) }
      }
    } catch (failure) { if (token === generation.current) { setController(undefined); setStep('mapping'); fail(failure) } }
  }
  function requestClose() {
    if (busy || controller?.phase === 'paused' || controller?.rows.some(row => row.attempts) && !['completed', 'stopped'].includes(controller.phase)) { setStopPrompt(true); return }
    if (source && !controller?.rows.some(row => row.attempts)) { setStopPrompt(true); return }
    props.close()
  }
  const organization = props.authority.organization?.()
  const organizationLabel = organization?.id === props.orgId ? organization.name || organization.id : props.orgId
  const actionable = rows.filter(row => row.state === 'pending').length
  const invalid = counts?.invalid ?? 0
  const stepText = runningView ? t(`importPhase_${phaseText}`) : busy ? t(`importPhase_${controller?.phase}`) : t(`importStep_${step}`)
  return <FormDialog open onOpenChange={open => { if (!open) requestClose() }} title={<><span aria-hidden="true">{t('importTitle', { entity: t(`entity_${props.entity}`) })}</span><span className="sr-only">{t('importTitle', { entity: t(`entity_${props.entity}`) })} · {stopPrompt ? t('importStopTitle') : stepText}</span></>}
    description={t('importDescription') + ((step === 'choose' || step === 'mapping') ? ' ' + t('importOrganization', { org: organizationLabel }) : '')} maxWidth="sm:max-w-[760px]" closeLabel={t('close')}
    onCloseAutoFocus={event => { event.preventDefault(); props.restoreFocus() }}>
    <div data-import-state={stopPrompt ? 'stop-prompt' : controller?.phase ?? step} className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
      <h2 tabIndex={-1} ref={heading} className="font-medium outline-none">{stopPrompt ? t('importStopTitle') : stepText}</h2>
      {stopPrompt ? <p>{t('importCloseWarning')}</p> : <>
        {error && <p role="alert" ref={globalError} tabIndex={-1}>{explain(error)}{errorLine !== undefined && <> · {t('importErrorLine', { line: errorLine })}</>}</p>}
        {(step === 'choose' || step === 'mapping') && <>
          <label className="block">{t('importMode')}<select className="block w-full border rounded p-2" value={mode} onChange={event => { invalidate(); setMode(event.target.value as ImportMode) }}>{props.definition.modes.map(value => <option key={value} value={value}>{t(`importMode_${value}`)}</option>)}</select></label>
          <label className="block">{t('importFile')}<input className="block w-full min-w-0 text-sm" type="file" accept=".csv,text/csv" onChange={async event => {
            invalidate(); setFile(undefined); setSource(undefined)
            const selected = event.target.files?.[0], token = generation.current
            if (!selected) return
            if (selected.size > IMPORT_LIMITS.bytes) { setError('file_limit'); return }
            try { const bytes = new Uint8Array(await selected.arrayBuffer()); if (!mounted.current || generation.current !== token) return; setSource({ bytes, name: selected.name }); await parse(bytes) } catch (failure) { fail(failure) }
          }} /></label>
          <p className="text-sm">{t('importLimits')}</p>
          {source && <p className="text-sm break-all">{source.name} · {source.bytes.byteLength} B</p>}
          <label className="block">{t('importDelimiter')}<select className="block w-full border rounded p-2" value={delimiter} onChange={event => { const next = event.target.value as typeof delimiter; setDelimiter(next); if (source) void parse(source.bytes, next); else invalidate() }}>
            <option value="auto">{t('importAuto')}</option><option value=";">{t('importSemicolon')}</option><option value=",">{t('importComma')}</option>
          </select></label>
          <Button variant="outline" aria-describedby={`${prefix}-id-help`} disabled={props.blocked || props.authority.pending?.()} onClick={() => { if (!props.authority.pending?.() && props.authority.current() === scopeAtOpen.current) download(resultCsv(['id', ...props.definition.fields.map(field => field.name)], []), `${props.entity}-template.csv`) }}>{t('importTemplate')}</Button>
          <p id={`${prefix}-id-help`} className="text-sm">{t('importIdHelp')}</p>
        </>}
        {step === 'mapping' && file && <>
          <p>{t('importMappingHelp')}</p>
          {file.headers.map((header, index) => <label key={index} className="block break-all">{header}<select className="block w-full min-w-0 border rounded p-2" value={mapping[index] ?? '__unresolved'} onChange={event => { invalidate(); setMapping(old => old.map((value, i) => i === index ? event.target.value === '__unresolved' ? null : event.target.value : value)) }}>
            <option value="__unresolved">{t('importMapChoose')}</option><option value="">{t('importIgnore')}</option>
            <option value="id">ID</option><option value="version">{t('importVersion')}</option>
            {props.definition.fields.map(field => <option value={field.name} key={field.name}>{field.label} ({field.name})</option>)}
          </select></label>)}
          <h3>{t('importSample')}</h3>
          <ol className="space-y-2 text-sm">{file.records.slice(0, 5).map(row => <li key={row.recordNumber} className="break-all">{row.recordNumber}: {row.cells.join(' · ')}</li>)}</ol>
        </>}
        {controller && step !== 'mapping' && <>
          <p>{t('importFilterNotice')}</p>
          <p role="status" aria-live="polite">{t('importSummary', { total: rows.length, create: rows.filter(row => row.operation === 'create' && row.state === 'pending').length, update: rows.filter(row => row.operation === 'update' && row.state === 'pending').length, unchanged: counts?.unchanged, invalid })}</p>
          {runningView && <>
            <progress aria-label={t('importProgress')} max={rows.length || 1} value={rows.filter(row => !['pending', 'sending'].includes(row.state)).length} className="w-full" />
            <p role="status" aria-live="polite">{t('importResultCounts', { created: rows.filter(row => row.state === 'succeeded' && row.operation === 'create').length, updated: rows.filter(row => row.state === 'succeeded' && row.operation === 'update').length, rejected: counts?.rejected, unknown: counts?.unknown, excluded: counts?.excluded, notAttempted: counts?.not_attempted, unchanged: counts?.unchanged, invalid: counts?.invalid, queued: counts?.pending, sending: counts?.sending, reviewed: counts?.reviewed_observed })}</p>
            {controller.reason && <p role="alert">{explain(controller.reason)}</p>}
            {controller.phase === 'paused' && controller.retryAt > 0 && <p>{t('importRetryAt', { time: new Date(controller.retryAt).toLocaleTimeString() })}</p>}
          </>}
          {step === 'confirm' && <p>{t('importConfirmText', { create: rows.filter(row => row.operation === 'create' && row.state === 'pending').length, update: rows.filter(row => row.operation === 'update' && row.state === 'pending').length, org: organizationLabel, excluded: invalid })}</p>}
          {!busy && rows.some(row => row.issues.length) && <section role="region" aria-label={t('importErrors')} tabIndex={-1} className="space-y-2">
            <h3 className="font-medium">{t('importErrors')}</h3>
            <ul>{rows.flatMap((row, rowIndex) => row.issues.map((issue, index) => <li key={issueId(row.recordNumber, index)}>
              <a href={`#${issueId(row.recordNumber, index)}`} className="underline" onClick={event => { event.preventDefault(); setPage(Math.floor(rowIndex / 25)); setFocusTarget({ id: issueId(row.recordNumber, index) }) }}>
                {t('importRecord', { record: row.recordNumber, line: row.lineStart })}{issue.field && ` · ${props.definition.fields.find(field => field.name === issue.field)?.label ?? issue.field}`} · {explain(issue.code)}
              </a>
            </li>))}</ul>
          </section>}
          <ol aria-label={t('importRows')} className="space-y-3 text-sm">
            {rows.slice(page * 25, (page + 1) * 25).map(row => <li key={row.recordNumber} className="min-w-0 border rounded p-3 break-words" data-import-row={row.recordNumber}>
              <p>{t('importRecord', { record: row.recordNumber, line: row.lineStart })} · {t(`importMode_${row.operation}`)} · {t(`importRow_${row.state}`)}</p>
              {row.id && <p>ID: {row.id}</p>}
              {row.expectedVersion !== undefined && <p>{t('importVersion')}: {row.expectedVersion}</p>}
              {Object.entries(row.values).map(([field, value]) => <p key={field}>{props.definition.fields.find(item => item.name === field)?.label}: {row.expectedVersion !== undefined ? `${JSON.stringify(row.before[field])} → ` : ''}{JSON.stringify(value)}</p>)}
              {row.issues.map((issue, index) => <p key={index} id={issueId(row.recordNumber, index)} tabIndex={-1}><ErrorIcon />{issue.field && `${props.definition.fields.find(item => item.name === issue.field)?.label ?? issue.field}: `}{explain(issue.code)}</p>)}
              {row.errorCode && <p><ErrorIcon />{explain(row.errorCode)}</p>}
              {row.resolution && <p>{t(`importResolution_${row.resolution}`)}</p>}
              {row.state === 'unknown' && row.resolution === 'observed_match' && <Button variant="outline" disabled={busy || props.blocked || props.authority.pending?.()} onClick={() => { try { controller.acknowledgeObserved(row.recordNumber) } catch (failure) { fail(failure) } }}>{t('importAcknowledgeObserved')}</Button>}
            </li>)}
          </ol>
          {rows.length > 25 && <nav aria-label={t('importPages')} className="flex flex-wrap items-center gap-2"><Button variant="outline" disabled={page === 0} onClick={() => setPage(value => value - 1)}>{t('previousPage')}</Button><span>{page + 1} / {Math.ceil(rows.length / 25)}</span><Button variant="outline" disabled={(page + 1) * 25 >= rows.length} onClick={() => setPage(value => value + 1)}>{t('nextPage')}</Button></nav>}
          {step === 'preview' && !busy && invalid > 0 && <label className="flex items-start gap-2"><input type="checkbox" checked={skip} onChange={event => setSkip(event.target.checked)} />{t('importSkip', { count: invalid })}</label>}
        </>}
      </>}
      <div data-slot="mutation-footer" className="flex flex-wrap justify-end gap-2">
        {stopPrompt ? <>
          <Button variant="outline" onClick={() => setStopPrompt(false)}>{t('importContinueEditing')}</Button>
          {controller && ['running', 'confirming', 'paused'].includes(controller.phase) ? <Button onClick={() => { controller.stop(); setStopPrompt(false); setStep('result') }}>{t('importStop')}</Button> : <Button onClick={props.close}>{t('importDiscard')}</Button>}
        </> : <>
          <Button variant="outline" onClick={requestClose}>{t(runningView ? 'close' : 'cancel')}</Button>
          {step === 'mapping' && <Button disabled={props.blocked || props.authority.pending?.()} onClick={() => { void validate() }}>{t('importValidate')}</Button>}
          {step === 'preview' && !busy && <><Button variant="outline" onClick={() => { invalidate(); setStep('mapping') }}>{t('importBack')}</Button><Button disabled={!actionable || invalid > 0 && !skip} onClick={() => setStep('confirm')}>{t('importReview')}</Button></>}
          {step === 'confirm' && !busy && <><Button variant="outline" onClick={() => setStep('preview')}>{t('importBack')}</Button><Button disabled={props.blocked || props.authority.pending?.()} onClick={() => { setError(undefined); void controller?.confirm(skip).then(() => { if (mounted.current) setStep('result') }).catch(fail) }}>{t('importCommit', { count: actionable })}</Button></>}
          {runningView && (controller?.phase === 'running' || controller?.phase === 'paused') && <Button variant="outline" onClick={() => controller.stop()}>{t('importStop')}</Button>}
          {controller?.phase === 'paused' && <Button disabled={busy || props.blocked || props.authority.pending?.()} onClick={() => { void controller.resume().catch(fail) }}>{t('importRetry')}</Button>}
          {runningView && (!busy || controller?.phase === 'stopped') && <Button variant="outline" disabled={props.blocked || props.authority.pending?.()} onClick={() => { try { download(controller!.csv(explain), `${props.entity}-import-results.csv`) } catch (failure) { fail(failure) } }}>{t('importDownload')}</Button>}
        </>}
      </div>
    </div>
  </FormDialog>
}

function ErrorIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" className="inline size-4 mr-1"><path d="M12 3 2 21h20L12 3Zm0 6v5m0 3v1" /></svg>
}
