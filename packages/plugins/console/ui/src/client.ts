import type { Node } from './index'
export type FieldMeta = { type: string; required: boolean; readOnly: boolean; computed: boolean; userLink: boolean; values?: string[]; ref?: string; refDisplay?: string }
export type EntityMeta = { displayField: string; fields: Record<string, FieldMeta> }
export type Issue = { path: (string | number)[]; code: string }
export class ApiFailure extends Error {
  constructor(public status: number, public code: string, public issues?: Issue[], public reason?: string) { super(code) }
}
export type RecordData = Record<string, unknown> & { id: string; version: number }
/** The server's answer for one reference. `unavailable` deliberately carries no identifier. */
export type RefLabel = { status: 'ok'; entity: string; display: string | null; row: Record<string, unknown> & { id: string } } | { status: 'unavailable' | 'empty' }
export type RefLabels = Record<string, RefLabel>
/** The server accepts at most this many labels in one query; its cost budgets may allow fewer. */
const LABEL_LIMIT = 8
const tooExpensive = (error: unknown) => error instanceof ApiFailure && error.code === 'query_too_expensive'
/** The query's answers for an entity, field or records the user may not read. */
export const readRefused = (error: unknown) => error instanceof ApiFailure && (error.code === 'field_forbidden' || error.code === 'policy_violation')
type CacheEvent = { kind: 'invalidate'; refetch: boolean } | { kind: 'detail'; entity: string; id: string; record: RecordData } | { kind: 'settled'; entity: string; id: string }
/** Missing or malformed metadata is unknown, including on otherwise readable records. */
function hasAvailability(row: Record<string, unknown>): boolean {
  const actions = row.actions
  return Object.hasOwn(row, 'actions') && !!actions && typeof actions === 'object' && !Array.isArray(actions)
    && Object.values(actions).every(action => action && typeof action === 'object' && typeof action.enabled === 'boolean'
      && (action.enabled || typeof action.reason === 'string' && action.reason.length > 0))
}
export type Member = { user_id: string; email: string }
/** `total` is absent when the server cannot count the matching records within its query limits. */
export type ListData = { data: RecordData[]; next_cursor: string | null; total?: number }
export type ClientRequestInit = RequestInit & { credentials?: 'same-origin' }
export type ListBind = { search?: string; sort?: string; dir?: string; page?: number; limit?: number }
export function canonicalJSON(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJSON((value as Record<string, unknown>)[key])).join(',') + '}'
  return JSON.stringify(value)
}
export const cacheKey = (kind: string, entity: string, request: unknown) => canonicalJSON({ kind, entity, request })
/** Only placed, editable fields can enter a generic write body. */
export function diff(meta: EntityMeta, layout: Node[], initial: Record<string, unknown>, draft: Record<string, unknown>, writable?: readonly string[], hidden?: ReadonlySet<string>): Record<string, unknown> {
  const body: Record<string, unknown> = {}, issues: Issue[] = []
  function walk(nodes: Node[]) {
    for (const node of nodes) {
      if (typeof node !== 'string') { if ('children' in node) walk(node.children); continue }
      const field = meta.fields[node]
      if (writable && !writable.includes(node) || !field || field.readOnly || field.computed || field.userLink) continue
      let value = draft[node]
      // An untouched value is never rewritten, not even to trim it.
      if (value !== undefined && value !== null && value !== '' && value === initial[node]) continue
      if ((field.type === 'string' || field.type === 'text') && typeof value === 'string') value = value.trim()
      if (value === '' || value === null || value === undefined) {
        // The server nulls a reference the user may not read; leaving it untouched keeps it.
        if (hidden?.has(node) && (initial[node] ?? null) === null) continue
        if (field.required) { issues.push({ path: [node], code: 'required' }); continue }
        value = null
      }
      if (value !== (initial[node] ?? null)) body[node] = value
    }
  }
  walk(layout)
  if (issues.length) throw new ApiFailure(400, 'validation_error', issues)
  return body
}
export function createClient(options: { baseURL: string; orgId: string; actorId: string; fetch: (url: string, init: ClientRequestInit) => Promise<Response>; onAuthorizationFailure?: (status: 401 | 403, write?: boolean) => void }) {
  const transport = options.fetch
  const cache = new Map<string, unknown>(), latest = new Map<string, object>()
  let epoch = 0, revision = 0, writes = 0
  const listeners = new Set<(event: CacheEvent) => void>()
  function notify(event: CacheEvent) {
    revision++
    for (const listener of listeners) listener(event)
  }
  function invalidate(refetch = true) {
    epoch++; cache.clear(); latest.clear()
    notify({ kind: 'invalidate', refetch })
  }
  async function wire(path: string, signal: AbortSignal, method = 'GET', body?: unknown, extra?: Record<string, string>, mayRefuse = false, refused?: () => void) {
    signal.throwIfAborted()
    try {
      const response = await transport(options.baseURL.replace(/\/$/, '') + path, {
        signal, method, credentials: 'same-origin', headers: { 'X-Organization-Id': options.orgId, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      signal.throwIfAborted()
      // A refused record write may leave access unchanged: the caller keeps its draft first.
      if (response.status === 403 && refused) { refused(); options.onAuthorizationFailure?.(403, true) }
      else if (response.status === 401 || response.status === 403 && !mayRefuse) options.onAuthorizationFailure?.(response.status)
      const value = await response.json() as Record<string, unknown>
      signal.throwIfAborted()
      if (!response.ok) throw new ApiFailure(response.status, String(value.error ?? 'api_error'), value.issues as Issue[] | undefined, typeof value.reason === 'string' ? value.reason : undefined)
      return value
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof ApiFailure) throw error
      throw new ApiFailure(0, 'network')
    }
  }
  async function read<T>(kind: string, entity: string, request: unknown, signal: AbortSignal, fetcher: () => Promise<unknown>): Promise<T> {
    signal.throwIfAborted()
    const key = cacheKey(kind, entity, request)
    if (cache.has(key)) return cache.get(key) as T
    const ticket = {}, generation = epoch
    latest.set(key, ticket)
    const value = await fetcher()
    signal.throwIfAborted()
    if (generation !== epoch || latest.get(key) !== ticket) throw new DOMException('Superseded request', 'AbortError')
    latest.delete(key); cache.set(key, value)
    return value as T
  }
  const entityPath = (entity: string) => '/api/' + encodeURIComponent(entity)
  const query = (kind: string, entity: string, request: object, signal: AbortSignal, version?: unknown, mayRefuse?: boolean) =>
    read<ListData>(kind, entity, { request, version }, signal, () => wire('/query', signal, 'POST', request, undefined, mayRefuse))
  /** Adds labels to a page of rows. The server's `relations` and `exists` budgets depend on every
   * reference of the entity and of its targets, so a refused batch is halved: requests grow with
   * the number of reference fields, never with the number of rows.
   */
  async function labelled<T extends Record<string, unknown> & { id: string }>(entity: string, meta: EntityMeta, rows: T[], fields: string[], signal: AbortSignal): Promise<(T & { __labels?: RefLabels })[]> {
    if (!rows.length || !fields.length) return rows
    const labels: RefLabels[] = rows.map(row => ({ ...row.__labels as RefLabels | undefined }))
    const ids = rows.map(row => row.id), versions = rows.map(row => row.version)
    for (let start = 0, size = LABEL_LIMIT; start < fields.length;) {
      const batch = fields.slice(start, start + size)
      try {
        const page = await query('labels', entity, { entity, select: ['id'], where: { id: { in: ids } }, labels: batch, limit: rows.length }, signal, versions)
        const found = new Map(page.data.map(row => [row.id, row.__labels as RefLabels]))
        ids.forEach((id, i) => Object.assign(labels[i], found.get(id)))
        start += batch.length
      } catch (error) {
        if (!tooExpensive(error)) throw error
        if (batch.length > 1) { size = batch.length >> 1; continue }
        // Even one label exceeds the budget next to this entity's own references: read its targets
        // directly. The server sends a hidden reference as null, which only a required field proves.
        const name = batch[0], { ref, refDisplay, required } = meta.fields[name]
        const targets = [...new Set(rows.flatMap(row => row[name] == null ? [] : [String(row[name])]))]
        // A refusal is an answer here, not a stale session: the references stay unavailable.
        const page = targets.length ? await query('targets', ref!, { entity: ref, select: [...new Set(['id', refDisplay!])], where: { id: { in: targets } }, limit: targets.length }, signal, versions, true)
          .catch(error => { if (!readRefused(error)) throw error; return undefined }) : undefined
        const found = new Map(page?.data.map(row => [row.id, row]))
        rows.forEach((row, i) => {
          const target = found.get(String(row[name]))
          if (target) labels[i][name] = { status: 'ok', entity: ref!, display: refDisplay!, row: target }
          else if (row[name] != null || required) labels[i][name] = { status: 'unavailable' }
        })
        start++
      }
    }
    return rows.map((row, i) => ({ ...row, __labels: labels[i] }))
  }
  async function one(entity: string, request: { id: string }, signal: AbortSignal, requireDetail = false): Promise<RecordData> {
    const key = cacheKey('one', entity, request), row = cache.get(key) as RecordData | undefined, generation = epoch
    signal.throwIfAborted()
    if (row && (!requireDetail || hasAvailability(row))) return row
    if (row) cache.delete(key)
    const record = await read<RecordData>('one', entity, request, signal, () => wire(entityPath(entity) + '/' + encodeURIComponent(request.id), signal))
    signal.throwIfAborted()
    if (generation !== epoch || cache.get(key) !== record) throw new DOMException('Superseded request', 'AbortError')
    notify({ kind: 'detail', entity, id: request.id, record })
    return record
  }
  // Managed owner refreshes publish their GET result to mounted consumers. Other
  // queries remain invalidated until settlement, without automatic refetches during the write.
  async function refreshOwner(entity: string, id: string, signal: AbortSignal) {
    return one(entity, { id }, signal, true)
  }
  async function write(entity: string, id: string | undefined, path: string, method: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, refused?: () => void) {
    signal.throwIfAborted()
    writes++; invalidate(false)
    try {
      return await wire(path, signal, method, body, headers, false, refused)
    } catch (error) {
      // Once sent, even an aborted/network-failed write has an uncertain outcome.
      invalidate(false)
      if (id && !signal.aborted) {
        try { await refreshOwner(entity, id, signal) } catch { /* Preserve the write's original error. */ }
      }
      throw error
    } finally { writes-- }
  }
  async function mutate(entity: string, id: string | undefined, path: string, method: string, body: unknown, headers: Record<string, string>, signal: AbortSignal, refused: () => void = () => {}) {
    let succeeded = false
    try {
      const row = await write(entity, id, path, method, body, headers, signal, refused) as RecordData
      succeeded = true
      return row
    } finally {
      if (succeeded || !id) invalidate()
      else notify({ kind: 'settled', entity, id })
    }
  }
  async function actWith(entity: string, id: string, name: string, body: Record<string, unknown>, signal: AbortSignal): Promise<{ record: RecordData; result: Record<string, unknown> }> {
    const detail = entityPath(entity) + '/' + encodeURIComponent(id)
    try {
      const result = await write(entity, id, detail + '/actions/' + encodeURIComponent(name), 'POST', body, {}, signal)
      invalidate(false)
      // Only GET establishes detail freshness, irrespective of the command's ID,
      // metadata or credentials. Use the same epoch/abort guards as ordinary reads.
      const record = await refreshOwner(entity, id, signal)
      return { record, result }
    } finally { notify({ kind: 'settled', entity, id }) }
  }
  return {
    async members(signal: AbortSignal): Promise<Member[]> {
      const response = await wire('/orgs/' + encodeURIComponent(options.orgId) + '/members', signal)
      return (response.data as Member[]).map(({ user_id, email }) => ({ user_id, email }))
    },
    scope: { actorId: options.actorId, orgId: options.orgId },
    subscribe(listener: (event: CacheEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    invalidate: () => invalidate(),
    snapshot: () => revision,
    detailFresh: (entity: string, id: string, row: RecordData) => writes === 0 && cache.get(cacheKey('one', entity, { id })) === row && hasAvailability(row),
    one,
    /** Labels of one record's references, authorized by the same list query as the rows. */
    async labels(entity: string, meta: EntityMeta, record: Record<string, unknown> & { id: string }, fields: string[], signal: AbortSignal): Promise<RefLabels> {
      const [row] = await labelled(entity, meta, [record], fields, signal)
      return row.__labels ?? {}
    },
    /** Records of a referenced entity that the current user may read, searched on the server. */
    choices(entity: string, display: string, search: string, cursor: string | null, signal: AbortSignal): Promise<ListData> {
      const request = { entity, select: [...new Set(['id', display])], limit: 25, orderBy: [{ field: display, dir: 'asc' }],
        ...(search && display !== 'id' ? { search: { text: search, fields: [display] } } : {}), ...(cursor ? { cursor } : {}) }
      return read<ListData>('choices', entity, request, signal, () => wire('/query', signal, 'POST', request))
    },
    /** The label row of one referenced record; absent when the user may not read it. */
    async choice(entity: string, display: string, id: string, signal: AbortSignal): Promise<RecordData | null> {
      const request = { entity, select: [...new Set(['id', display])], where: { id: { eq: id } }, limit: 1 }
      const page = await query('targets', entity, request, signal, undefined, true).catch(error => { if (!readRefused(error)) throw error; return undefined })
      return page?.data[0] ?? null
    },
    /** The records of `entity` whose account link is the signed-in user; none when they may not be read. */
    async linked(entity: string, signal: AbortSignal): Promise<string[]> {
      const request = { entity, select: ['id'], where: { user: { eq: options.actorId } }, limit: 100 }
      const page = await query('targets', entity, request, signal, undefined, true).catch(error => { if (!readRefused(error)) throw error; return undefined })
      return page?.data.map(row => row.id) ?? []
    },
    /** A list session owns its opaque forward cursor; search/sort changes start a new chain.
     * `where` limits the rows. A whole list (`whole`) counts them and sorts references by label;
     * otherwise the total is not asked for and a refused read is the caller's answer, not a stale session.
     */
    list(entity: string, meta: EntityMeta, readable?: readonly string[], labels: string[] = [], where?: Record<string, unknown>, whole = !where) {
      // `fit` is the number of labels the server last accepted on the list query itself.
      // `counted` keeps one chain's pages on the same query shape, which its cursor is bound to.
      let bind: ListBind = {}, cursor: string | null = null, generation = 0, counted = true, fit = Math.min(labels.length, LABEL_LIMIT)
      async function page(input: ListBind, signal: AbortSignal, more: boolean): Promise<ListData> {
        if (Object.keys(input).some(key => !['search', 'sort', 'dir', 'page', 'limit'].includes(key)) || [input.page, input.limit].some(value => value !== undefined && !(Number.isSafeInteger(value) && value >= 1)) || input.dir && !['asc', 'desc'].includes(input.dir) || input.sort && !readable && !(input.sort === 'id' || Object.hasOwn(meta.fields, input.sort))) throw new ApiFailure(0, 'manifest_error')
        const changed = canonicalJSON(input) !== canonicalJSON(bind)
        if (changed || !more) { cursor = null; generation++ }
        bind = { ...input }
        const ticket = generation
        const allowed = readable ? new Set(readable) : undefined
        const selected = [...new Set(['id', 'version', ...Object.keys(meta.fields)])].filter(field => !allowed || allowed.has(field))
        const sort = input.sort && (!allowed || allowed.has(input.sort)) ? input.sort : !allowed || allowed.has(meta.displayField) ? meta.displayField : 'id'
        const limit = input.limit ?? 25
        // A chosen reference column sorts by what it shows, never by the stored identifier.
        const byLabel = whole && sort === input.sort && meta.fields[sort]?.type === 'ref' && !!meta.fields[sort].refDisplay
        // A numbered page is read by offset; the first page keeps the query and the cursor it had.
        const offset = !more && (input.page ?? 1) > 1 ? (input.page! - 1) * limit : undefined
        const request = { entity, select: selected, limit, ...(where ? { where } : {}),
          orderBy: [{ field: sort, dir: input.dir || 'asc', ...(byLabel ? { label: true } : {}) }],
          ...(input.search && (!allowed || allowed.has(meta.displayField)) && meta.displayField !== 'id' ? { search: { text: input.search, fields: [meta.displayField] } } : {}), ...(more && cursor ? { cursor } : {}),
        }
        const first = !request.cursor, offered = fit
        // A related card shows no total, so its query does not ask for one.
        let result: ListData, count = whole && (first || counted), skip = offset
        for (;;) {
          try { result = await query('list', entity, { ...request, ...(skip ? { offset: skip } : {}), ...(count ? { includeTotal: true } : {}), ...(fit ? { labels: labels.slice(0, fit) } : {}) }, signal, undefined, !whole); break }
          catch (error) {
            if (!tooExpensive(error)) throw error
            if (fit) { fit >>= 1; continue }
            // Still refused with no labels, so the total does not fit: list without it, labels restored.
            if (!first || !count) throw error
            // Without a total there are no numbered pages: start at the first page and follow the cursor.
            count = false; fit = offered; skip = undefined
          }
        }
        const data = await labelled(entity, meta, result.data, labels.slice(fit), signal)
        signal.throwIfAborted()
        if (ticket !== generation) throw new DOMException('Superseded list', 'AbortError')
        cursor = result.next_cursor
        counted = count
        return { ...result, data: data as RecordData[] }
      }
      return { load: (input: ListBind, signal: AbortSignal) => page(input, signal, false), more: (signal: AbortSignal) => page(bind, signal, true) }
    },
    async act(entity: string, id: string, name: string, signal: AbortSignal): Promise<RecordData> {
      return (await actWith(entity, id, name, {}, signal)).record
    },
    actWith,
    create: (entity: string, body: unknown, draftKey: string, signal: AbortSignal, refused?: () => void) => mutate(entity, undefined, entityPath(entity), 'POST', body, { 'Idempotency-Key': draftKey }, signal, refused),
    update: (entity: string, id: string, version: number, body: unknown, signal: AbortSignal, refused?: () => void) => {
      if (!Number.isSafeInteger(version) || version < 1) throw new ApiFailure(400, 'version_required')
      return mutate(entity, id, entityPath(entity) + '/' + encodeURIComponent(id), 'PATCH', body, { 'If-Match': `"${version}"` }, signal, refused)
    },
  }
}
export type Client = ReturnType<typeof createClient>
