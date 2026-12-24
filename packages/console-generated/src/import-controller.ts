import { importHash } from './import-diagnostics'
import type { ReadQuery, Result } from './read'
import type { WriteRequest } from './write-transport'
import { ImportError, resultCsv } from './import-csv'
import { importCounts, type ImportAttempt, type ImportDefinition, type ImportRow } from './import-model'

export interface ImportAuthority {
  current: () => string | undefined
  /** Optional label from the same verified snapshot used by current(). */
  organization?: () => { id: string; name?: string } | undefined
  /** A background recheck retains its verified snapshot but blocks new starts. */
  pending?: () => boolean
  refresh: (beforeSend?: () => Promise<void>) => Promise<string | undefined>
}
export interface ImportHost extends ImportAuthority {
  request: (query: ReadQuery) => Promise<Result>
  write: WriteRequest
  onDenied?: () => void
  changed?: () => void
  settled?: () => void | Promise<void>
  rootLimit?: number
  inputBytes?: number
  now?: () => number
  wait?: (ms: number) => Promise<void>
}
export type ImportPhase = 'validating' | 'preview' | 'confirming' | 'running' | 'paused' | 'stopped' | 'completed' | 'discarded'
interface FrozenRow extends Pick<ImportRow, 'recordNumber' | 'lineStart' | 'operation' | 'id' | 'expectedVersion' | 'before' | 'values' | 'createKey'> { path: string; method: string; body: Record<string, any> }
const owners = new Map<string, ImportController>()
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const safeCodes = ['validation_error', 'version_conflict', 'field_forbidden', 'policy_violation', 'not_found', 'constraint_conflict', 'idempotency_payload_mismatch', 'rule_failed', 'invalid_transition']
export function retryAfter(value: string | undefined, now: number) {
  if (value && /^\d+(?:\.\d+)?$/.test(value.trim())) { const ms = Number(value) * 1000; return Number.isFinite(ms) ? ms : 5000 }
  const date = value && /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim()) ? Date.parse(value) : NaN
  return Number.isFinite(date) ? Math.max(0, date - now) : 5000
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { Object.freeze(value); for (const child of Object.values(value)) freeze(child) }
  return value
}
/** One owner, one request in flight, one frozen payload per row. No persistence or library retry. */
export class ImportController {
  rows: ImportRow[]
  phase: ImportPhase = 'validating'
  retryAt = 0
  settling = false
  reason?: string
  readonly runId = crypto.randomUUID()
  readonly scope: string
  planHash?: string
  private lastStart = -Infinity
  private starts: number[] = []
  private stopped = false
  private alive = true
  private active?: Promise<void>
  private payloads = new Map<ImportRow, Readonly<FrozenRow>>()
  private notifiedAttempts = 0
  private abort?: AbortController
  constructor(readonly definition: ImportDefinition, rows: ImportRow[], private host: ImportHost, public fileByteHash?: string) {
    this.scope = host.current() ?? ''
    this.rows = structuredClone(rows)
    if (!this.scope) throw new ImportError('authority')
  }
  private emit() { if (this.alive) this.host.changed?.() }
  private guard() {
    if (!this.alive || this.host.current() !== this.scope) { this.discard(); throw new ImportError('authority') }
  }
  private async slot(settling = false) {
    this.guard()
    const now = this.host.now ?? Date.now, wait = this.host.wait ?? delay
    do {
      if (this.stopped && !settling) return
      while (this.host.pending?.() || now() < this.retryAt) {
        if (this.stopped && !settling) return
        await wait(this.host.pending?.() ? 50 : Math.min(1000, this.retryAt - now())); this.guard()
      }
      // 200 ms gap, plus the 5th-previous start + 1050 ms so any [t, t+1000) window holds at most 5 starts with a 50 ms reserve.
      await wait(Math.max(0, this.lastStart + 200 - now(), (this.starts.length >= 5 ? this.starts[this.starts.length - 5] + 1050 : -Infinity) - now()))
      this.guard()
    } while (this.host.pending?.() || now() < this.retryAt)
    this.lastStart = now(); this.starts.push(this.lastStart); if (this.starts.length > 5) this.starts.shift()
  }
  private async readIds(entity: string, ids: string[], select: string[]) {
    const found = new Map<string, Record<string, any>>()
    const size = Math.max(1, Math.min(100, this.host.rootLimit ?? 100))
    const unique = [...new Set(ids)]
    const queryFor = (batch: string[]): ReadQuery => ({ entity, select, limit: batch.length, where: { id: { in: batch } } })
    for (let offset = 0; offset < unique.length;) {
      const batch: string[] = []
      while (batch.length < size && offset < unique.length) {
        const candidate = [...batch, unique[offset]]
        if (new TextEncoder().encode(JSON.stringify(queryFor(candidate))).byteLength > (this.host.inputBytes ?? 64_000)) {
          if (!batch.length) throw new ImportError('query_limit')
          break
        }
        batch.push(unique[offset++])
      }
      await this.slot()
      if (this.stopped) throw new ImportError('stopped')
      const response = await this.host.request(queryFor(batch))
      this.guard()
      // Even a buggy callback may not expand the requested projection or row set.
      for (const row of response.data) if (batch.includes(row.id)) found.set(row.id, Object.fromEntries(select.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])))
    }
    return found
  }
  async prepare() {
    this.guard()
    const updates = this.rows.filter(row => row.operation === 'update' && !row.issues.length)
    const fields = [...new Set(updates.flatMap(row => Object.keys(row.values)))]
    try {
      const current = await this.readIds(this.definition.entity, updates.map(row => row.id!), ['id', 'version', ...fields])
      const refs = new Map<string, Set<string>>()
      for (const row of this.rows.filter(row => !row.issues.length)) for (const field of this.definition.fields) if (field.field.type === 'ref' && typeof row.values[field.name] === 'string') {
        const target = field.field.entity!
        if (!refs.has(target)) refs.set(target, new Set())
        refs.get(target)!.add(row.values[field.name])
      }
      const visibleRefs = new Map<string, Map<string, Record<string, any>>>()
      for (const [target, ids] of refs) visibleRefs.set(target, await this.readIds(target, [...ids], ['id']))
      this.guard()
      for (const row of this.rows) {
        for (const field of this.definition.fields) if (field.field.type === 'ref' && typeof row.values[field.name] === 'string' && !visibleRefs.get(field.field.entity!)?.has(row.values[field.name])) row.issues.push({ code: 'reference', field: field.name })
        if (row.operation === 'update' && !row.issues.length) {
          const before = current.get(row.id!)
          if (!before || !Number.isSafeInteger(before.version) || before.version < 1 || Object.keys(row.values).some(key => !Object.hasOwn(before, key))) row.issues.push({ code: 'unavailable' })
          else if (row.suppliedVersion !== undefined && row.suppliedVersion !== before.version) row.issues.push({ code: 'version' })
          else {
            row.expectedVersion = before.version
            row.before = Object.fromEntries(Object.keys(row.values).map(key => [key, before[key]]))
            row.values = Object.fromEntries(Object.entries(row.values).filter(([key, value]) => value !== before[key]))
            row.before = Object.fromEntries(Object.keys(row.values).map(key => [key, before[key]]))
          }
        }
        row.state = row.issues.length ? 'invalid' : row.operation === 'update' && !Object.keys(row.values).length ? 'unchanged' : 'pending'
      }
      for (const row of this.rows) {
        const body = row.operation === 'update' ? { ...row.values, version: row.expectedVersion } : row.values
        const digest = await importHash(JSON.stringify(body)); this.guard(); row.payloadHash = digest
      }
      this.phase = 'preview'; this.emit()
    } catch (error) { this.handleReadError(error); throw error }
  }
  private handleReadError(error: unknown) {
    const status = (error as { status?: number })?.status
    if (status === 401 || status === 403) { this.host.onDenied?.(); this.discard() }
  }
  confirm(skipInvalid: boolean) {
    if (this.active || this.phase !== 'preview') return this.active ?? Promise.resolve()
    if (this.rows.some(row => row.state === 'invalid') && !skipInvalid) return Promise.reject(new ImportError('invalid_rows'))
    if (!this.rows.some(row => row.state === 'pending')) return Promise.reject(new ImportError('no_changes'))
    this.phase = 'confirming'; this.emit()
    this.active = this.confirmAndRun(skipInvalid).finally(() => { this.active = undefined })
    return this.active
  }
  private async confirmAndRun(skipInvalid: boolean) {
    try {
      const refreshed = await this.host.refresh(() => this.slot())
      this.guard()
      if (refreshed !== this.scope) throw new ImportError('authority')
      if (owners.has(this.scope) && owners.get(this.scope) !== this) throw new ImportError('busy')
      owners.set(this.scope, this)
      for (const row of this.rows) {
        if (row.state === 'invalid' && skipInvalid) row.state = 'excluded'
        if (row.state !== 'pending') continue
        if (row.operation === 'create') row.createKey = `${this.runId}-${row.recordNumber}`
        const { recordNumber, lineStart, operation, id, expectedVersion, before, values, createKey } = row
        this.payloads.set(row, freeze(structuredClone({ recordNumber, lineStart, operation, id, expectedVersion, before, values, createKey,
          path: `/api/${this.definition.entity}${operation === 'update' ? '/' + encodeURIComponent(id!) : ''}`, method: operation === 'create' ? 'POST' : 'PATCH',
          body: operation === 'update' ? { ...values, version: expectedVersion } : values,
        })))
      }
      for (const [row, payload] of this.payloads) {
        const digest = await importHash(JSON.stringify(payload.body)); this.guard(); row.payloadHash = digest
      }
      const digest = await importHash(JSON.stringify({ scope: this.scope, fileByteHash: this.fileByteHash,
        rows: this.rows.map(row => ({ recordNumber: row.recordNumber, operation: row.operation, state: row.state, id: row.id, expectedVersion: row.expectedVersion, payloadHash: row.payloadHash })) }))
      this.guard(); this.planHash = digest
      await this.run()
    } catch (error) {
      this.handleReadError(error)
      if (error instanceof ImportError && error.code === 'authority') this.discard()
      else if (this.alive) { this.reason = error instanceof ImportError ? error.code : 'request'; this.phase = 'preview'; this.emit() }
      throw error
    }
  }
  private async finish() {
    const attempts = this.rows.reduce((sum, row) => sum + row.attempts, 0)
    if (attempts > this.notifiedAttempts && this.host.settled && this.host.current() === this.scope) {
      this.notifiedAttempts = attempts
      this.settling = true; this.emit()
      try { await this.slot(true); this.guard(); await this.host.settled() }
      catch { /* A list refresh cannot reclassify already settled row outcomes. */ }
      finally { this.settling = false }
    }
    if (this.phase !== 'paused' && owners.get(this.scope) === this) owners.delete(this.scope)
    this.emit()
  }
  private async run() {
    this.phase = 'running'; this.reason = undefined; this.emit()
    try {
      for (const row of this.rows) {
        if (row.state !== 'pending') continue
        if (this.stopped) break
        await this.slot()
        if (this.stopped) break
        this.guard()
        const plan = this.payloads.get(row)
        if (!plan) throw new ImportError('authority')
        const { recordNumber, lineStart, operation, id, expectedVersion, before, values, createKey } = plan
        Object.assign(row, structuredClone({ recordNumber, lineStart, operation, id, expectedVersion, before, values, createKey }))
        row.state = 'sending'; row.attempts++; row.correlation = `${this.runId}-${row.recordNumber}-${row.attempts}`
        const attempt: ImportAttempt = { ordinal: row.attempts, correlationId: row.correlation, startedAt: (this.host.now ?? Date.now)(), outcome: 'sending' }
        ;(row.attemptHistory ??= []).push(attempt)
        this.emit()
        this.abort = new AbortController()
        const timeout = setTimeout(() => this.abort?.abort(), 30_000)
        try {
          // Re-stamp after row bookkeeping/emit so the 200 ms spacing is measured to the actual fetch start.
          this.lastStart = (this.host.now ?? Date.now)(); this.starts[this.starts.length - 1] = this.lastStart
          const response = await this.host.write(plan.path, plan.method, plan.body, plan.createKey, { signal: this.abort.signal, correlationId: row.correlation })
          this.guard()
          attempt.outcome = 'succeeded'; attempt.httpStatus = operation === 'create' ? 201 : 200
          if (typeof response?.id === 'string') attempt.confirmedId = response.id
          if (Number.isSafeInteger(response?.version)) attempt.confirmedVersion = response.version
          row.state = 'succeeded'
          row.errorCode = undefined; row.resolution = undefined; row.unresolvedAttempt = false
          if (typeof response?.id === 'string') row.id = response.id
        } catch (error) {
          this.guard()
          const failure = error as { status?: number; code?: string; retryAfter?: string }
          attempt.httpStatus = failure?.status
          row.errorCode = safeCodes.includes(failure?.code ?? '') ? failure.code : 'request'
          if (failure?.status === 401 || failure?.status === 403) {
            row.state = row.unresolvedAttempt ? 'unknown' : 'rejected'
            if (row.unresolvedAttempt && row.attempts >= 3) row.resolution = 'needs_review'
            this.stopped = true; this.reason = 'authority'; this.host.onDenied?.()
          } else if (failure?.status === 429) {
            row.state = row.unresolvedAttempt ? 'unknown' : 'pending'; row.errorCode = 'rate_limit'
            this.retryAt = (this.host.now ?? Date.now)() + retryAfter(failure.retryAfter, (this.host.now ?? Date.now)())
            if (row.attempts >= 3) {
              row.state = row.unresolvedAttempt ? 'unknown' : 'rejected'
              if (row.unresolvedAttempt) row.resolution = 'needs_review'
              this.reason = 'retry_limit'; this.stopped = true
            }
            else { this.phase = 'paused'; this.reason = 'rate_limit'; break }
          } else if (row.unresolvedAttempt) {
            // A failed replay cannot disprove an earlier unknown write outcome.
            row.state = 'unknown'
            if (row.attempts >= 3) row.resolution = 'needs_review'
            if (failure?.code === 'idempotency_payload_mismatch') { this.stopped = true; this.reason = 'needs_review' }
            else { this.phase = 'paused'; this.reason = 'unknown'; break }
          } else if (failure?.status && failure.status >= 400 && failure.status < 500) {
            row.state = 'rejected'
            if (failure.code === 'idempotency_payload_mismatch') { this.stopped = true; this.reason = 'needs_review' }
          } else {
            row.state = 'unknown'; row.unresolvedAttempt = true
            if (row.attempts >= 3) row.resolution = 'needs_review'
            this.phase = 'paused'; this.reason = 'unknown'; break
          }
        } finally {
          if (attempt.outcome !== 'succeeded') {
            attempt.outcome = row.errorCode === 'rate_limit' ? 'rate_limited' : row.state === 'rejected' ? 'rejected' : 'unknown'
            attempt.errorCode = row.errorCode
          }
          attempt.finishedAt = (this.host.now ?? Date.now)()
          clearTimeout(timeout); this.abort = undefined
        }
      }
      this.guard()
      if (this.stopped) { this.stopRemaining(); this.phase = 'stopped' }
      else if (this.phase === 'running') this.phase = this.rows.some(row => row.state === 'unknown') ? 'paused' : 'completed'
    } catch (error) { if (this.alive) throw error }
    finally { await this.finish() }
  }
  private stopRemaining() {
    for (const row of this.rows) if (row.state === 'pending') row.state = !row.attempts ? 'not_attempted' : row.errorCode === 'rate_limit' && !row.unresolvedAttempt ? 'rejected' : 'unknown'
  }
  stop() {
    this.stopped = true
    if (this.phase === 'paused') {
      this.stopRemaining()
      this.phase = 'stopped'; if (!this.active && !this.settling) void this.finish()
    }
    this.emit()
  }
  resume() {
    if (this.active || this.phase !== 'paused' || this.stopped) return this.active ?? Promise.resolve()
    this.active = this.reconcileAndRun().finally(() => { this.active = undefined })
    return this.active
  }
  private async reconcileAndRun() {
    try {
      this.guard()
      const wait = this.host.wait ?? delay, now = this.host.now ?? Date.now
      // Avoid browser timer overflow on a long Retry-After; Stop remains responsive.
      while (now() < this.retryAt && !this.stopped) { await wait(Math.min(1000, this.retryAt - now())); this.guard() }
      this.guard(); if (this.stopped) return
      if (await this.host.refresh(() => this.slot()) !== this.scope) { this.discard(); return }
      this.guard(); if (this.stopped) return
      for (const row of this.rows.filter(row => row.state === 'unknown')) {
        if (this.stopped) return
        const plan = this.payloads.get(row)
        if (!plan) { this.discard(); return }
        if (row.attempts >= 3) { row.resolution = 'needs_review'; continue }
        await wait(row.attempts * 1000); this.guard(); if (this.stopped) return
        if (plan.operation === 'create') row.state = 'pending'
        else {
          const found = (await this.readIds(this.definition.entity, [plan.id!], ['id', 'version', ...Object.keys(plan.before)])).get(plan.id!)
          this.guard(); if (this.stopped) return
          if (found && found.version === plan.expectedVersion && Object.entries(plan.before).every(([key, value]) => found[key] === value)) { row.resolution = 'retryable_original'; row.state = 'pending' }
          else row.resolution = found && found.version > plan.expectedVersion! && Object.entries(plan.values).every(([key, value]) => found[key] === value) ? 'observed_match' : 'needs_review'
        }
      }
      await this.run()
    } catch (error) { this.handleReadError(error); if (this.alive && !this.stopped) { this.reason = 'request'; this.phase = 'paused'; this.emit() } }
    finally { if (this.stopped && this.alive) await this.finish() }
  }
  /** Only the user may accept observed values; this never proves our write committed. */
  acknowledgeObserved(recordNumber: number) {
    this.guard()
    if (this.active || this.settling || !['paused', 'stopped'].includes(this.phase) || this.host.pending?.()) return
    const row = this.rows.find(item => item.recordNumber === recordNumber)
    if (row?.state !== 'unknown' || row.resolution !== 'observed_match') return
    row.state = 'reviewed_observed'; row.errorCode = undefined
    if (this.phase === 'paused' && !this.rows.some(item => ['unknown', 'pending', 'sending'].includes(item.state))) {
      this.phase = 'completed'; this.reason = undefined
      if (owners.get(this.scope) === this) owners.delete(this.scope)
    }
    this.emit()
  }
  discard() {
    const notify = this.alive
    this.alive = false; this.stopped = true; this.phase = 'discarded'
    this.rows = []; this.payloads.clear(); this.planHash = undefined; this.fileByteHash = undefined
    if (!this.abort && owners.get(this.scope) === this) owners.delete(this.scope)
    if (notify) this.host.changed?.()
    // Let an already dispatched write settle; finish() then releases its scope lock.
  }
  csv(label: (code: string) => string) {
    this.guard()
    if (this.host.pending?.()) throw new ImportError('authority_pending')
    return resultCsv(['record_number', 'line_start', 'operation', 'id', 'status', 'error_code', 'error', 'correlation', 'create_retry_key'], this.rows.map(row => [row.recordNumber, row.lineStart, row.operation, row.id, row.state, row.errorCode ?? row.issues[0]?.code, row.errorCode || row.issues.length ? label(row.errorCode ?? row.issues[0].code) : '', row.correlation, row.createKey]))
  }
  get counts() { return importCounts(this.rows) }
}
