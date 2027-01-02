/// <reference path="../css.d.ts" />
import './auth-entry'
import '../styles.css'
import { createContext, createElement as h, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate, useRouterState } from '@tanstack/react-router'
import { ApiFailure, cacheKey, canonicalJSON, createClient, diff, readRefused, type Client, type ClientRequestInit, type EntityMeta, type FieldMeta, type Issue, type RecordData, type RefLabel, type RefLabels } from '../client'
import { buildPath, type Node, type Page, type RelatedNode, type Slot } from '../index'
import type { Manifest, ResolvedLink } from '../check'
import type { I18n, Translate } from '../i18n'
import { TranslationContext } from '../i18n-context'
import type { AccessBinding } from './access-card'
import { RefPicker, type RefChoice } from './ref-picker'
import { BooleanControl, DateTimeControl, type ControlProps } from './controls'
import { formatScalar } from './values'
export { AccessCard, type AccessBinding, type AccessState } from './access-card'
import { gate, type Capabilities } from '../gate'
export { gate, type Capabilities } from '../gate'
import { useAuthDirty } from './auth-dirty'
import { KeptDraftContext, type KeptDraft } from './kept-draft'
export { useAuthDirty } from './auth-dirty'
export { Session } from './session'
export { AuthShell, authReturnTo, createAuthI18n, type AuthShellProps } from './auth-shell'
export { Shell } from './shell'
export type State<T> = { kind: 'loading' | 'empty' | 'notFound' | 'forbidden' | 'network' | 'uniqueConflict' | 'refEqualityMismatch' | 'refImmutable' } | { kind: 'ready'; data: T } | { kind: 'validation'; issues: Issue[] }
export function failureState(error: unknown): State<never> {
  return error instanceof ApiFailure && error.status === 404 ? { kind: 'notFound' } : error instanceof ApiFailure && error.status === 403 ? { kind: 'forbidden' }
    : error instanceof ApiFailure && error.status === 422 && error.code === 'ref_equality_mismatch' ? { kind: 'refEqualityMismatch' }
    : error instanceof ApiFailure && error.status === 409 && error.code === 'ref_immutable' ? { kind: 'refImmutable' }
    : error instanceof ApiFailure && error.status === 409 && error.code === 'unique_conflict' ? { kind: 'uniqueConflict' }
    : error instanceof ApiFailure && error.issues ? { kind: 'validation', issues: error.issues } : { kind: 'network' }
}
type Runtime = { client: Client; identity: { actorId: string; orgId: string }; t: Translate; language?: string; slots: Record<string, Slot>; caps?: Capabilities }
const browser = globalThis as typeof globalThis & { confirm(message: string): boolean }
const Context = createContext<Runtime | null>(null)
export type ProviderProps = { caps?: Capabilities; onAuthorizationFailure?: (status: 401 | 403, write?: boolean) => void; identity: Runtime['identity']; t: Runtime['t']; baseURL?: string; fetch?: (url: string, init: ClientRequestInit) => Promise<Response>; slots?: Record<string, Slot>; i18n?: I18n; children?: ReactNode }
/** Scope replacement remounts observers and drafts, and discards both caches. */
export function ConsoleProvider({ identity, t, baseURL = '', fetch: transport = globalThis.fetch, slots = {}, i18n, caps, onAuthorizationFailure, children }: ProviderProps) {
  const language = useSyncExternalStore(i18n?.subscribe ?? (() => () => {}), i18n?.language ?? (() => ''), i18n?.language ?? (() => ''))
  // A fresh translator identity per language makes memoized authored consumers re-render on language change.
  const translate = useMemo<Translate>(() => Object.assign(t.bind(null), { exists: t.exists }), [t, language])
  const scopeKey = canonicalJSON([identity.actorId, identity.orgId, caps ?? null])
  const client = useMemo(() => createClient({ baseURL, ...identity, fetch: transport, onAuthorizationFailure }), [baseURL, scopeKey, transport, onAuthorizationFailure])
  const queries = useMemo(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false, structuralSharing: false } } }), [client])
  useEffect(() => client.subscribe(event => {
    if (event.kind === 'detail') queries.setQueryData([cacheKey('one', event.entity, { id: event.id })], event.record)
    else if (event.kind === 'invalidate') {
      void queries.cancelQueries()
      void queries.invalidateQueries({ refetchType: event.refetch ? 'active' : 'none' })
    } else {
      const owner = cacheKey('one', event.entity, { id: event.id })
      // The client already attempted this owner once, including on refusals.
      void queries.invalidateQueries({ predicate: query => query.queryKey[0] !== owner })
    }
  }), [client, queries])
  useEffect(() => () => queries.clear(), [queries])
  return h(Context.Provider, { value: { client, identity, t: translate, language: language || undefined, slots, caps }, key: canonicalJSON([baseURL, scopeKey]) }, h(TranslationContext.Provider, { value: translate }, h(QueryClientProvider, { client: queries }, children)))
}
export function useRuntime() { const runtime = useContext(Context); if (!runtime) throw new Error('ConsoleProvider is required'); return runtime }
export function useRecord(entity: string, id: string) {
  const { client } = useRuntime()
  useSyncExternalStore(client.subscribe, client.snapshot, client.snapshot)
  const query = useQuery({ queryKey: [cacheKey('one', entity, { id })], queryFn: ({ signal }) => client.one(entity, { id }, signal, true) })
  const availabilityFresh = !!query.data && !query.isFetching && !query.isError && client.detailFresh(entity, id, query.data)
  const data = query.data && (availabilityFresh ? query.data : { ...query.data, actions: undefined })
  const state: State<RecordData> = data ? { kind: 'ready', data } : query.isPending ? { kind: 'loading' } : failureState(query.error)
  return { state, availabilityFresh, reload: async () => { client.invalidate(); const result = await query.refetch(); if (result.error) throw result.error; return result.data! } }
}
export function useList(entity: string, metadata: EntityMeta, bind: Record<string, string>, labels: string[] = [], where?: Record<string, { eq: string }>) {
  const { client, caps } = useRuntime(), queries = useQueryClient(), key = canonicalJSON(bind), metaKey = canonicalJSON(metadata), labelKey = canonicalJSON(labels), whereKey = canonicalJSON(where ?? null)
  const session = useMemo(() => client.list(entity, metadata, caps?.entities[entity]?.readable ?? [], labels, where), [client, entity, metaKey, labelKey, key, whereKey])
  const queryKey = cacheKey('list', entity, { bind, metadata, labels, ...(where ? { where } : {}) })
  const query = useInfiniteQuery({ queryKey: [queryKey], initialPageParam: false,
    queryFn: ({ signal, pageParam }) => pageParam ? session.more(signal) : session.load(bind, signal),
    getNextPageParam: page => page.next_cursor ? true : undefined,
  })
  // Cursor chains belong to one mounted binding; revisiting a search starts at page one.
  useEffect(() => () => queries.removeQueries({ queryKey: [queryKey], exact: true }), [queries, queryKey])
  const rows = query.data?.pages.flatMap(page => page.data) ?? []
  const state: State<RecordData[]> = query.error ? failureState(query.error) : query.isPending ? { kind: 'loading' } : rows.length ? { kind: 'ready', data: rows } : { kind: 'empty' }
  return { state, total: query.data?.pages.at(-1)?.total, refused: readRefused(query.error), more: () => { void query.fetchNextPage() }, hasMore: query.hasNextPage, loadingMore: query.isFetchingNextPage }
}
/** Reference fields placed in a layout; `userLink` stays with the access card. */
function referenceFields(metadata: EntityMeta, nodes: Node[]): string[] {
  const names = nodes.flatMap(node => typeof node === 'string' ? [node] : 'children' in node ? referenceFields(metadata, node.children) : [])
  return [...new Set(names)].filter(name => Object.hasOwn(metadata.fields, name) && metadata.fields[name].type === 'ref' && !metadata.fields[name].userLink)
}
/** Read text of a stored value; an empty value stays empty. */
function displayText(value: unknown, type: string | undefined, entity: string, field: string, translate: Translate, language?: string) {
  if (value === null || value === undefined || value === '') return ''
  if (type === 'bool') return translate('sdk:' + !!value)
  const key = `domain:enum.${entity}.${field}.${value}`
  if (type === 'enum' || !type) return translate.exists?.(key) ? translate(key) : String(value)
  return formatScalar(value, type, language) ?? String(value)
}
/** An identifier is never a fallback: a label the server withholds reads as unavailable. */
function labelText(label: RefLabel | undefined, translate: Translate, entities?: Manifest['entities'], language?: string): string {
  if (!label || label.status === 'empty') return ''
  const value = label.status === 'ok' && label.display ? label.row[label.display] : undefined
  return label.status === 'ok' && value != null && value !== '' ? displayText(value, entities?.[label.entity]?.fields[label.display!]?.type, label.entity, label.display!, translate, language) : translate('sdk:unavailable')
}
function useRefLabels(entity: string, metadata: EntityMeta, record: Record<string, unknown>, fields: string[]) {
  const { client } = useRuntime(), id = String(record.id ?? ''), version = record.version
  const enabled = !!id && fields.length > 0
  const query = useQuery({ queryKey: [cacheKey('labels', entity, { id, version, fields })], enabled, queryFn: ({ signal }) => client.labels(entity, metadata, { ...record, id }, fields, signal) })
  return { labels: query.data, pending: enabled && query.isPending, error: query.error }
}
type FieldProps = ControlProps & { meta: FieldMeta; enumKey: string; multiline: boolean; error?: string }
const textarea = ({ name, value, change, error }: FieldProps) => h('textarea', { className: 'wb-control', 'aria-label': name, 'aria-invalid': !!error, rows: 4, value: value == null ? '' : String(value), onChange: (e: { target: { value: string } }) => change(e.target.value) })
const input = (type: string, numeric = false) => ({ name, value, change, error }: FieldProps) => h('input', { className: 'wb-control', 'aria-label': name, 'aria-invalid': !!error, type, value: value == null ? '' : String(value), onChange: (e: { target: { value: string } }) => change(numeric && e.target.value !== '' ? Number(e.target.value) : e.target.value) })
const structuralStyle = { row: { display: 'flex', flexWrap: 'wrap' as const, gap: '1rem' }, columns: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 18rem), 1fr))', gap: '1rem' } }
const fieldRenderers: Record<string, (props: FieldProps) => ReactNode> = {
  string: input('text'), text: props => props.multiline ? textarea(props) : input('text')(props), int: input('number', true), float: input('number', true),
  datetime: props => h(DateTimeControl, props), bool: props => h(BooleanControl, props),
  enum: ({ meta, name, value, change, error, t: translate, enumKey }) => h('select', { className: 'wb-control', 'aria-label': name, 'aria-invalid': !!error, value: value == null ? '' : String(value), onChange: (e: { target: { value: string } }) => change(e.target.value) }, h('option', { value: '' }, ''), ...meta.values!.map(v => h('option', { key: v, value: v }, translate(enumKey + v)))),
  ref: () => null,
}
export type RenderContext = Runtime & { metadata: EntityMeta; entity: string; mode?: Page['mode']; record: Record<string, unknown>; draft?: Record<string, unknown>; change?: (name: string, value: unknown) => void; issues?: Issue[]
  entities?: Manifest['entities']; revision?: number; labels?: RefLabels; picked?: Record<string, RefChoice>; pick?: (name: string, choice: RefChoice | null) => void; openReference?: (entity: string, id: string) => (() => void) | undefined; related?: (node: RelatedNode) => ReactNode }
/** Every structural node shares this traversal; fields dispatch solely by metadata type. */
export function renderNode(node: Node, ctx: RenderContext): ReactNode {
  const permission = gate(ctx.caps, { entities: { [ctx.entity]: ctx.metadata } })
  if (typeof node !== 'string') {
    if (node.kind === 'action') return h(RecordAction, { ctx, name: node.name })
    if (node.kind === 'tabs') return h(Tabs, { node, ctx })
    if (node.kind === 'related') return ctx.related?.(node) ?? null
    if (node.kind !== 'slot') return h(node.kind === 'section' || node.kind === 'tab' ? 'section' : 'div', { 'data-layout': node.kind, style: structuralStyle[node.kind as keyof typeof structuralStyle] }, 'title' in node && node.title && h('h2', null, ctx.t('ui:' + node.title)), ...node.children.map((child, i) => h('div', { key: i }, renderNode(child, ctx))))
    const slot = ctx.slots[node.id]
    if (!slot) return h('p', { role: 'alert' }, ctx.t('sdk:unsupported') + ': ' + node.id)
    const props: Record<string, unknown> = {}
    for (const [key, spec] of Object.entries(slot.props)) {
      const value = node.props[key] ?? ('default' in spec ? spec.default : undefined)
      if (spec.kind === 'when' && value !== ctx.mode) return null
      if (spec.kind === 'field' && !permission.readable(ctx.entity, String(value))) return null
      props[key] = spec.kind === 'field' ? (ctx.draft ?? ctx.record)[String(value)] : spec.kind === 'key' ? ctx.t('ui:' + value) : value
    }
    return h(ResolvedSlot, { slot, props, ctx })
  }
  if (!permission.readable(ctx.entity, node)) return null
  const field = ctx.metadata.fields[node], renderer = field && fieldRenderers[field.type]
  const editable = permission.writable(ctx.entity, node) && !!ctx.change && field && !field.readOnly && !field.computed && !field.userLink
  const reference = field?.type === 'ref' && !field.userLink
  if (!renderer || editable && reference && !field.refDisplay) return h('p', { role: 'alert' }, ctx.t('sdk:unsupported') + ': ' + (field?.type ?? node))
  const error = ctx.issues?.filter(issue => issue.path[0] === node).map(issue => issue.code).join(', ')
  if (reference) return renderReference(node, field, !!editable, error, ctx)
  const name = ctx.t('domain:field.' + ctx.entity + '.' + node), id = `wb-${ctx.entity}-${node}`
  const multiline = field.type === 'text' && node !== ctx.metadata.displayField
  return h('div', { className: 'wb-field' }, h('label', editable && field.type === 'bool' ? { htmlFor: id } : null, name),
    // The key remounts uncontrolled inputs once the record is replaced by a server copy.
    editable ? h('div', { key: ctx.revision, className: 'wb-field-control' }, renderer({ meta: field, id, name, field: node, multiline, required: field.required, invalid: !!error, t: ctx.t, enumKey: 'domain:enum.' + ctx.entity + '.' + node + '.', value: ctx.draft?.[node], saved: ctx.record[node], change: value => ctx.change!(node, value), error }))
      : h('span', field.type === 'text' && ctx.mode !== 'list' ? { className: 'wb-multiline' } : null, displayText(ctx.record[node], field.type, ctx.entity, node, ctx.t, ctx.language)),
    error && h('span', { role: 'alert' }, ctx.t(error === 'required' ? 'sdk:required' : 'sdk:validation')))
}
function renderReference(node: string, field: FieldMeta, editable: boolean, error: string | undefined, ctx: RenderContext) {
  const target = field.ref!, display = field.refDisplay!, name = ctx.t('domain:field.' + ctx.entity + '.' + node)
  const permission = gate(ctx.caps, { entities: {} })
  const listable = editable && !!ctx.caps?.entities[target]?.operations?.includes('read') && permission.readable(target, 'id') && permission.readable(target, display)
  const saved = ctx.record[node] ?? null, value = editable ? ctx.draft?.[node] || null : saved
  const picked = ctx.picked?.[node], label = ctx.labels?.[node]
  // The saved label describes only the saved value, including a hidden one the server sent as null.
  const text = value !== null && picked?.id === value ? picked.text : value === saved ? labelText(label, ctx.t, ctx.entities, ctx.language) : ''
  const open = ctx.mode === 'detail' && label?.status === 'ok' && label.display ? ctx.openReference?.(target, label.row.id) : undefined
  return h('div', { className: 'wb-field' }, h('label', null, name),
    listable ? h(RefPicker, { client: ctx.client, translate: ctx.t, name, target, display, value: value === null ? null : String(value), text, clearable: !field.required, invalid: !!error,
      describe: row => row[display] == null || row[display] === '' ? ctx.t('sdk:unavailable') : displayText(row[display], ctx.entities?.[target]?.fields[display]?.type, target, display, ctx.t, ctx.language), onChange: choice => ctx.pick!(node, choice) })
      : open ? h('button', { className: 'wb-control wb-record-link', type: 'button', onClick: open }, text) : h('span', null, text || (editable ? ctx.t('sdk:unavailable') : '')),
    error && h('span', { role: 'alert' }, ctx.t(error === 'required' ? 'sdk:required' : 'sdk:validation')))
}
function ResolvedSlot({ slot, props, ctx }: { slot: Slot; props: Record<string, unknown>; ctx: RenderContext }) {
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [controller])
  const resolved = { ...props }
  for (const [key, spec] of Object.entries(slot.props)) if (spec.kind === 'access') {
    resolved[key] = Object.hasOwn(ctx.record, 'access') && ctx.record.access ? {
      state: ctx.record.access, actions: ctx.record.actions ?? {},
      run: async (name: string, input: Record<string, unknown>) => (await ctx.client.actWith(ctx.entity, String(ctx.record.id), name, input, controller.signal)).result,
      ...(gate(ctx.caps, { entities: {} }).resource('members.read') ? { candidates: () => ctx.client.members(controller.signal) } : {}),
    } as AccessBinding : undefined
  }
  return h(slot.component, { ...resolved, t: ctx.t })
}
export function reasonKey(reason: string) { return reason === 'sdk.action_unavailable' ? 'sdk:action_unavailable' : (reason.startsWith('access.') ? 'sdk:' : 'ui:') + reason }
function RecordAction({ ctx, name }: { ctx: RenderContext; name: string }) {
  const [pending, setPending] = useState(false), [failure, setFailure] = useState<unknown>()
  const reasonId = useId()
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const actions = ctx.record.actions as Record<string, { enabled: boolean; reason?: string }> | undefined
  if (!actions || !Object.hasOwn(actions, name)) return null
  const action = actions[name]
  const reason = !action.enabled && action.reason
  async function run() {
    if (pending || !action.enabled) return
    controller.current = new AbortController(); setPending(true); setFailure(undefined)
    try { await ctx.client.act(ctx.entity, String(ctx.record.id), name, controller.current.signal) }
    catch (error) { if (!controller.current.signal.aborted) setFailure(error) }
    finally { if (!controller.current.signal.aborted) setPending(false) }
  }
  return h('div', null, h('button', { className: 'wb-control', type: 'button', disabled: pending || !action.enabled, 'aria-describedby': reason ? reasonId : undefined, onClick: () => { void run() } }, ctx.t('ui:actions.' + name)),
    reason && h('span', { id: reasonId }, ctx.t(reasonKey(reason))), !!failure && message(failureState(failure), ctx.t))
}
function Tabs({ node, ctx }: { node: Extract<Node, { children: Node[] }>; ctx: RenderContext }) {
  const [active, setActive] = useState(0)
  return h('div', null, 'title' in node && node.title && h('h2', null, ctx.t('ui:' + node.title)),
    h('div', { role: 'tablist' }, ...node.children.map((child, i) => h('button', { className: 'wb-control', key: i, type: 'button', role: 'tab', 'aria-selected': active === i, onClick: () => setActive(i) }, typeof child !== 'string' && 'title' in child && child.title ? ctx.t('ui:' + child.title) : String(i + 1)))),
    h('div', { role: 'tabpanel' }, node.children[active] && renderNode(node.children[active], ctx)))
}
function message(state: State<unknown>, translate: Runtime['t']) { return state.kind === 'ready' ? null : h('p', { className: 'wb-state', role: state.kind === 'loading' ? 'status' : 'alert' }, translate('sdk:' + state.kind)) }
function path(link: ResolvedLink | undefined, id?: string) {
  if (!link) return undefined
  return buildPath(link.to, Object.fromEntries(Object.keys(link.bind).map(name => [name, id ?? ''])))
}
/** The reference a related card fills into the create form it opens. */
export type Prefill = { entity: string; field: string; id: string }
type ViewProps = { definition: Page; route: Manifest['routes'][number]; entities: Manifest['entities']; params: Record<string, string | number>; search: Record<string, string | number>; navigate: (path: string, prefill?: Prefill) => void; prefill?: Prefill; slots?: Record<string, Slot>; routes?: Manifest['routes']; onDirty?: (dirty: boolean) => void }
function Form({ props, metadata, initial, reload }: { props: ViewProps; metadata: EntityMeta; initial: Record<string, unknown>; reload?: () => Promise<RecordData> }) {
  const runtime = useRuntime(), { client, t: translate } = runtime, { definition, route, navigate, onDirty } = props
  const [hadConflict, setHadConflict] = useState(false)
  // A refused save keeps its draft even when the reloaded capabilities remount the provider.
  const kept = useContext(KeptDraftContext), draftId = canonicalJSON([runtime.identity.actorId, runtime.identity.orgId, route.path, props.params, props.search, props.prefill ?? null])
  const [restored] = useState(() => kept?.draft?.id === draftId ? kept.draft : undefined), [scope] = useState(() => kept?.scope)
  const [refused, setRefused] = useState(!!restored)
  // A prefilled reference is a starting value, not an edit: leaving the untouched form asks nothing.
  const [preset] = useState(() => {
    const prefill = props.prefill
    if (definition.mode !== 'create' || !prefill || prefill.entity !== definition.entity || typeof prefill.id !== 'string' || !Object.hasOwn(metadata.fields, prefill.field)) return undefined
    const field = metadata.fields[prefill.field]
    return field.type === 'ref' && !field.userLink && runtime.caps?.entities[prefill.entity]?.writable?.includes(prefill.field) ? { ...prefill, target: field.ref!, display: field.refDisplay } : undefined
  })
  const start = preset ? { [preset.field]: preset.id } : initial
  const presetRow = useQuery({ queryKey: [cacheKey('targets', preset?.target ?? '', { id: preset?.id, display: preset?.display })], enabled: !!preset?.display,
    queryFn: ({ signal }) => client.choice(preset!.target, preset!.display!, preset!.id, signal) })
  const [base, setBase] = useState(restored?.base ?? start), [draft, setDraft] = useState(restored?.draft ?? start), [failure, setFailure] = useState<unknown>(), [saving, setSaving] = useState(false)
  const [revision, setRevision] = useState(0)
  const [draftKey] = useState(() => crypto.randomUUID()), controller = useRef<AbortController | null>(null)
  const dirty = canonicalJSON(base) !== canonicalJSON(draft)
  const [picked, setPicked] = useState<Record<string, RefChoice>>(restored?.picked ?? {})
  const latest = useRef<KeptDraft>({ id: draftId, base, draft, picked })
  latest.current = { id: draftId, base, draft, picked }
  useEffect(() => {
    if (!kept || !refused) return
    kept.draft = latest.current
    // Leaving the form discards it; a replaced provider scope does not.
    return () => { if (kept.scope === scope) kept.draft = undefined }
  }, [refused, base, draft, picked])
  const references = useRefLabels(definition.entity!, metadata, base, referenceFields(metadata, definition.layout))
  useAuthDirty(dirty)
  useEffect(() => { onDirty?.(dirty); return () => onDirty?.(false) }, [dirty, onDirty])
  useEffect(() => () => controller.current?.abort(), [])
  const destination = (id?: string) => path(route.links.detail, id) ?? path(route.links.list)
  function leave(to: string | undefined, confirm = true) {
    if (!to || confirm && dirty && !browser.confirm(translate('sdk:discardChanges'))) return
    onDirty?.(false); navigate(to)
  }
  async function save(unfinished: string[]) {
    if (saving || references.pending) return
    setFailure(undefined); setRefused(false)
    try {
      // A partly typed date has no value; saving it would silently clear or omit the field.
      if (unfinished.length) throw new ApiFailure(400, 'validation_error', unfinished.map(name => ({ path: [name], code: 'invalid' })))
      // An unchecked required checkbox on a new record means "No".
      const unchecked = definition.mode === 'create' ? Object.fromEntries(Object.entries(metadata.fields).filter(([, field]) => field.type === 'bool' && field.required).map(([name]) => [name, false])) : {}
      const body = diff(metadata, definition.layout, definition.mode === 'create' ? {} : base, { ...unchecked, ...draft }, runtime.caps?.entities[definition.entity!]?.writable ?? [], new Set(Object.entries(references.labels ?? {}).filter(([, label]) => label.status === 'unavailable').map(([name]) => name)))
      if (!Object.keys(body).length) { if (definition.mode === 'edit') leave(destination(String(base.id)), false); return }
      controller.current?.abort(); controller.current = new AbortController(); const signal = controller.current.signal
      setSaving(true)
      const refuse = () => { if (signal.aborted) return; if (kept) kept.draft = latest.current; setRefused(true) }
      const row = definition.mode === 'create' ? await client.create(definition.entity!, body, draftKey, signal, refuse) : await client.update(definition.entity!, String(base.id), Number(base.version), body, signal, refuse)
      signal.throwIfAborted(); setBase(row); setDraft(row); setRevision(value => value + 1); leave(destination(row.id), false)
    } catch (error) { if (!controller.current?.signal.aborted) { setFailure(error); if (error instanceof ApiFailure && error.status === 409 && error.code === 'version_conflict') setHadConflict(true) } }
    finally { if (!controller.current?.signal.aborted) setSaving(false) }
  }
  async function reloadCopy() {
    controller.current?.abort(); controller.current = new AbortController(); const signal = controller.current.signal
    setSaving(true)
    try { const row = await reload!(); signal.throwIfAborted(); setBase(row); setDraft(row); setRevision(value => value + 1); setFailure(undefined); setHadConflict(false) }
    catch (error) { if (!signal.aborted) setFailure(error) }
    finally { if (!signal.aborted) setSaving(false) }
  }
  const conflict = hadConflict
  const state = failure ? failureState(failure) : undefined
  const ctx: RenderContext = { ...runtime, slots: props.slots ?? runtime.slots, metadata, entity: definition.entity!, mode: definition.mode, record: { ...base, actions: initial.actions, access: initial.access }, entities: props.entities, revision, draft, change: (name, value) => setDraft(current => ({ ...current, [name]: value })), issues: state?.kind === 'validation' ? state.issues : [],
    labels: preset && !presetRow.isPending ? { [preset.field]: presetRow.data ? { status: 'ok', entity: preset.target, display: preset.display!, row: presetRow.data } : { status: 'unavailable' } } : references.labels, picked, pick: (name, choice) => {
      if (choice) setPicked(current => ({ ...current, [name]: choice }))
      setDraft(current => ({ ...current, [name]: choice?.id ?? null }))
    } }
  const singularKey = 'domain:entity.' + definition.entity + '.singular'
  return h('form', { className: 'wb-ui wb-panel wb-form', 'aria-label': translate.exists?.(singularKey) ? translate(singularKey) : undefined, noValidate: true, onSubmit: (e: { preventDefault(): void; currentTarget: { querySelectorAll(selector: string): Iterable<{ validity: { badInput: boolean }; getAttribute(name: string): string | null }> } }) => {
    e.preventDefault()
    void save(Array.from(e.currentTarget.querySelectorAll('input[type="datetime-local"]')).filter(node => node.validity.badInput).map(node => node.getAttribute('data-field')!))
  } },
    conflict ? h('div', { role: 'alert' }, translate('sdk:conflict'), h('button', { className: 'wb-control', type: 'button', disabled: saving, onClick: () => { void reloadCopy() } }, translate('sdk:reloadServerCopy'))) : refused ? h('p', { className: 'wb-state', role: 'alert' }, translate('sdk:saveRefused')) : state && message(state, translate),
    references.error && message(failureState(references.error), translate),
    ...definition.layout.map((node, i) => h('div', { key: i }, renderNode(node, ctx))),
    h('div', { className: 'wb-actions' }, h('button', { className: 'wb-control', 'data-primary': true, type: 'submit', disabled: saving || references.pending }, translate('sdk:save')),
    h('button', { className: 'wb-control', type: 'button', disabled: saving, onClick: () => leave(definition.mode === 'create' ? path(route.links.list) : destination(String(base.id))) }, translate('sdk:back')),
    h('button', { className: 'wb-control', type: 'button', disabled: saving, onClick: () => leave(definition.mode === 'create' ? path(route.links.list) : destination(String(base.id))) }, translate('sdk:cancel'))))
}
/** Links only to a referenced entity's single detail page, and only when the user may open it. */
function referenceLink(props: ViewProps, caps: Capabilities | undefined, entity: string, id: string) {
  const routes = props.routes?.filter(route => route.entity === entity && route.mode === 'detail') ?? []
  const params = Object.entries(routes[0]?.params ?? {})
  if (routes.length !== 1 || params.length !== 1 || params[0][1].kind !== 'id' || !gate(caps, { entities: props.entities }).allows(routes[0])) return undefined
  return () => props.navigate(buildPath(routes[0].path, { [params[0][0]]: id }))
}
function RecordView({ props, metadata, id }: { props: ViewProps; metadata: EntityMeta; id: string }) {
  const runtime = useRuntime(), { state, reload } = useRecord(props.definition.entity!, id)
  const detail = props.definition.mode !== 'edit' && state.kind === 'ready'
  const references = useRefLabels(props.definition.entity!, metadata, detail ? state.data : {}, referenceFields(metadata, props.definition.layout))
  if (state.kind !== 'ready') return message(state, runtime.t)
  if (props.definition.mode === 'edit') return h(Form, { props, metadata, initial: state.data, reload })
  const ctx = { ...runtime, slots: props.slots ?? runtime.slots, metadata, entity: props.definition.entity!, record: state.data, mode: props.definition.mode, entities: props.entities, labels: references.labels, openReference: (entity: string, target: string) => referenceLink(props, runtime.caps, entity, target),
    related: (node: RelatedNode) => h(RelatedCard, { key: node.entity + '.' + node.field, props, node, id }) }
  return h('div', { className: 'wb-ui wb-panel wb-detail' }, references.error && message(failureState(references.error), runtime.t), ...props.definition.layout.map((node, i) => h('div', { key: i }, renderNode(node, ctx))),
    props.route.links.edit && gate(runtime.caps, { entities: props.entities }).allows({ ...props.definition, mode: 'edit' }) && h('button', { className: 'wb-control', onClick: () => props.navigate(path(props.route.links.edit, state.data.id)!) }, runtime.t('sdk:edit')))
}
/** The create page of an entity, when there is exactly one static page the user may open. */
function createRoute(props: ViewProps, caps: Capabilities | undefined, entity: string) {
  const routes = props.routes?.filter(route => route.entity === entity && route.mode === 'create' && gate(caps, { entities: props.entities }).allows(route))
  return routes?.length === 1 && !Object.keys(routes[0].params).length ? routes[0] : undefined
}
function createText(entity: string, translate: Translate) {
  const objectKey = 'domain:entity.' + entity + '.object'
  return translate.exists?.(objectKey) ? translate('sdk:createEntity', { object: translate(objectKey) }) : translate('sdk:create')
}
const places = (nodes: Node[], field: string): boolean => nodes.some(node => typeof node === 'string' ? node === field : 'children' in node && places(node.children, field))
type RelatedProps = { props: ViewProps; node: RelatedNode; id: string }
/** Absent unless the user may read the entity and its reference field. */
function RelatedCard(card: RelatedProps) {
  const permission = gate(useRuntime().caps, { entities: card.props.entities }), { entity, field } = card.node
  return permission.allows({ entity, mode: 'list', data: {}, uses: [] }) && permission.readable(entity, field) ? h(RelatedList, card) : null
}
function RelatedList({ props, node, id }: RelatedProps) {
  const runtime = useRuntime(), { t: translate } = runtime, headingId = useId()
  const permission = gate(runtime.caps, { entities: props.entities }), metadata = permission.metadata(node.entity)
  const source = props.entities[node.entity], hiddenTitle = !permission.readable(node.entity, source.displayField)
  const titleReference = metadata.fields[metadata.displayField]?.type === 'ref'
  const columns = node.columns.filter(column => column !== source.displayField)
  const { state, refused, more, hasMore, loadingMore } = useList(node.entity, metadata, {}, referenceFields(metadata, [...(titleReference ? [metadata.displayField] : []), ...columns]), { [node.field]: { eq: id } })
  if (refused) return null
  const create = createRoute(props, runtime.caps, node.entity)
  // A form that does not place the field, or a user who may not write it, could not save the reference.
  const createPath = create && permission.writable(node.entity, node.field) && places(create.layout, node.field) ? buildPath(create.path, {}) : undefined
  function title(record: RecordData) {
    if (hiddenTitle) return translate('sdk:unavailable')
    return (titleReference ? labelText((record.__labels as RefLabels | undefined)?.[metadata.displayField], translate, props.entities, runtime.language) : displayText(record[metadata.displayField], metadata.fields[metadata.displayField]?.type, node.entity, metadata.displayField, translate, runtime.language)) || translate('sdk:unavailable')
  }
  function heading(record: RecordData) {
    const open = referenceLink(props, runtime.caps, node.entity, record.id)
    return open ? h('button', { className: 'wb-control wb-record-link', type: 'button', onClick: open }, title(record)) : h('span', null, title(record))
  }
  return h('section', { className: 'wb-panel wb-related', 'aria-labelledby': headingId },
    h('div', { className: 'wb-related-header' }, h('h2', { id: headingId }, translate('ui:' + node.title)),
      createPath && h('button', { className: 'wb-control', type: 'button', onClick: () => props.navigate(createPath, { entity: node.entity, field: node.field, id }) }, createText(node.entity, translate))),
    state.kind === 'empty' ? h('p', { className: 'wb-state', role: 'status' }, translate('sdk:empty')) : message(state, translate),
    state.kind === 'ready' && h('ul', { className: 'wb-list' }, ...state.data.map(record => h('li', { className: 'wb-list-item', key: record.id }, heading(record),
      ...columns.map(column => h('div', { key: column }, renderNode(column, { ...runtime, slots: props.slots ?? runtime.slots, metadata, entity: node.entity, record, mode: 'list', entities: props.entities, labels: record.__labels as RefLabels | undefined })))))),
    hasMore && h('button', { className: 'wb-control wb-related-more', type: 'button', disabled: loadingMore, onClick: more }, translate('sdk:loadMore')))
}
function ListView({ props, metadata }: { props: ViewProps; metadata: EntityMeta }) {
  const runtime = useRuntime(), { t: translate } = runtime, binding = Object.values(props.definition.data).find(binding => binding.kind === 'list')
  const resolved = Object.fromEntries(Object.entries(binding?.bind ?? {}).map(([key, ref]) => [key, String(props.search[ref.name] ?? props.params[ref.name] ?? '')]))
  // Labels travel with the rows, so a page of references costs no request per row.
  const titleReference = metadata.fields[metadata.displayField]?.type === 'ref'
  const labels = referenceFields(metadata, [...(titleReference ? [metadata.displayField] : []), ...props.definition.layout])
  const [bind, setBind] = useState(resolved), { state, total, more, hasMore, loadingMore } = useList(props.definition.entity!, metadata, bind, labels)
  const create = createRoute(props, runtime.caps, props.definition.entity!)
  const createPath = create && buildPath(create.path, {})
  useEffect(() => setBind(resolved), [canonicalJSON(resolved)])
  const caption = translate('domain:entity.' + props.definition.entity, { count: state.kind === 'ready' ? total ?? state.data.length : 0 })
  return h('div', { className: 'wb-ui' },
    // Without a server total the loaded rows are only a lower bound while more pages remain.
    h('p', { className: 'wb-list-count' }, state.kind === 'ready' && total === undefined && hasMore ? translate('sdk:atLeast', { caption }) : caption),
    h('div', { className: 'wb-panel' }, h('div', { className: 'wb-list-toolbar' },
    metadata.displayField !== 'id' && h('input', { className: 'wb-control', 'aria-label': translate('sdk:search'), placeholder: translate('sdk:search'), value: bind.search ?? '', onChange: (e: { target: { value: string } }) => setBind(current => ({ ...current, search: e.target.value })) }),
    h('select', { className: 'wb-control', 'aria-label': translate('sdk:sort'), value: bind.sort || metadata.displayField, onChange: (e: { target: { value: string } }) => setBind(current => ({ ...current, sort: e.target.value })) }, ...[...new Set(['id', ...Object.keys(metadata.fields)])].map(field => h('option', { key: field, value: field }, field === 'id' ? translate('sdk:identifier') : translate('domain:field.' + props.definition.entity + '.' + field)))),
    h('select', { className: 'wb-control', 'aria-label': translate('sdk:direction'), value: bind.dir || 'asc', onChange: (e: { target: { value: string } }) => setBind(current => ({ ...current, dir: e.target.value })) }, ...['asc', 'desc'].map(dir => h('option', { key: dir, value: dir }, translate('sdk:' + dir)))),
    createPath && h('button', { className: 'wb-control', 'data-primary': true, onClick: () => props.navigate(createPath) }, createText(props.definition.entity!, translate))),
    message(state, translate), state.kind === 'ready' && h('ul', { className: 'wb-list' }, ...state.data.map(record => h('li', { className: 'wb-list-item', key: record.id },
      props.route.links.detail && h('button', { className: 'wb-control wb-record-link', onClick: () => props.navigate(path(props.route.links.detail, record.id)!) }, titleReference ? labelText((record.__labels as RefLabels | undefined)?.[metadata.displayField], translate, props.entities, runtime.language) || translate('sdk:unavailable') : displayText(record[metadata.displayField], metadata.fields[metadata.displayField]?.type, props.definition.entity!, metadata.displayField, translate, runtime.language) || record.id),
      ...props.definition.layout.map((node, i) => h('div', { key: i }, renderNode(node, { ...runtime, slots: props.slots ?? runtime.slots, metadata, entity: props.definition.entity!, record, mode: 'list', entities: props.entities, labels: record.__labels as RefLabels | undefined })))))),
    hasMore && h('button', { className: 'wb-control', disabled: loadingMore, onClick: more }, translate('sdk:loadMore'))))
}
/** Standalone view also permits a host to inject its own navigation. */
export function PageView(input: ViewProps) {
  const runtime = useRuntime(), { t: translate } = runtime, primary = Object.values(input.definition.data)[0], kept = useContext(KeptDraftContext)
  const definition = { ...input.definition, entity: input.definition.entity ?? primary?.entity, mode: input.definition.mode ?? (primary?.kind === 'list' ? 'list' : primary ? 'detail' : undefined) }
  const props = { ...input, definition }, { route } = props
  const permission = gate(runtime.caps, { entities: props.entities })
  if (!permission.allows(definition)) {
    // A form that can no longer be opened must not bring its draft back later.
    if (kept) kept.draft = undefined
    return message({ kind: 'forbidden' }, translate)
  }
  const metadata = definition.entity && props.entities[definition.entity] && permission.metadata(definition.entity)
  const binding = Object.values(definition.data).find(binding => binding.kind === 'one')
  const id = binding?.bind.id && String(props.params[binding.bind.id.name] ?? props.search[binding.bind.id.name] ?? '')
  const back = path(route.links.list)
  const content = definition.kind === 'customPage' ? h(definition.component!) : !metadata ? h('div', null, ...definition.layout.map((node, i) => h('div', { key: i }, renderNode(node, { ...runtime, slots: props.slots ?? runtime.slots, metadata: { displayField: '', fields: {} }, entity: '', record: {} })))) : definition.mode === 'list' ? h(ListView, { props, metadata }) : definition.mode === 'create' ? h(Form, { props, metadata, initial: {} }) : id ? h(RecordView, { key: definition.entity + ':' + id, props, metadata, id }) : h('p', { role: 'alert' }, translate('sdk:notFound'))
  const heading = h('h1', null, translate('ui:' + definition.title))
  const showBack = back && back !== route.path && !['create', 'edit'].includes(definition.mode ?? '')
  return h('main', { className: 'wb-ui wb-page' }, showBack ? h('div', { className: 'wb-page-heading' },
    h('button', { className: 'wb-control wb-back', type: 'button', 'aria-label': translate('sdk:back'), title: translate('sdk:back'), onClick: () => props.navigate(back) },
      h('svg', { 'aria-hidden': true, viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'm12 19-7-7 7-7M19 12H5' }))),
    heading) : heading, content)
}
/** Generated wrappers run inside TanStack Router; browser back also guards drafts. */
export function RouteView(props: Omit<ViewProps, 'navigate' | 'onDirty' | 'prefill'>) {
  const { t: translate } = useRuntime(), navigate = useNavigate(), dirty = useRef(false)
  const prefill = useRouterState({ select: state => (state.location.state as { workbasePrefill?: Prefill }).workbasePrefill })
  useBlocker({ shouldBlockFn: () => dirty.current && !browser.confirm(translate('sdk:discardChanges')), enableBeforeUnload: () => dirty.current })
  // History state keeps the prefill out of the URL, whose search params each page validates strictly.
  return h(PageView, { ...props, prefill, navigate: (to, next) => { void navigate({ to, ...(next ? { state: { workbasePrefill: next } as never } : {}) }) }, onDirty: value => { dirty.current = value } })
}

/** Language choice is in memory; profile persistence belongs to the host. */
export function LanguageSwitcher({ i18n }: { i18n: I18n }) {
  const language = useSyncExternalStore(i18n.subscribe, i18n.language, i18n.language)
  return i18n.languages.length > 1 ? h('select', { className: 'wb-control', 'aria-label': i18n.t('sdk:language'), value: language, onChange: (event: { target: { value: string } }) => { void i18n.changeLanguage(event.target.value) } }, ...i18n.languages.map(lang => h('option', { key: lang, value: lang }, lang))) : null
}
