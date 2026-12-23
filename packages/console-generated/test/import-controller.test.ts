import { afterEach, expect, it, vi } from 'vitest'
import { ImportController, retryAfter, type ImportHost } from '../src/import-controller'
import { ImportError } from '../src/import-csv'
import { importCounts, importFingerprint } from '../src/import-model'
import { fixture, host } from './import-fixture'
import type { WriteMetadata } from '../src/write-transport'
const controllers: ImportController[] = []
afterEach(() => { for (const controller of controllers) controller.discard(); controllers.length = 0 })
function make(text: string, mode: 'create' | 'update' | 'mixed' = 'create', overrides: Partial<ImportHost> = {}) {
  const f = fixture(), transport = host(overrides)
  const controller = new ImportController(f.definition, f.rows(text, mode), transport.host)
  controllers.push(controller)
  return { ...transport, controller }
}
it.each([101, 205, 1000])('U08 %i update IDs use exact <=100 IN batches and authorized projection', async count => {
  const { controller, starts } = make('id,name\n' + Array.from({ length: count }, (_, i) => `w${i},After-${i}`).join('\n'), 'update')
  await controller.prepare()
  expect(controller.rows).toHaveLength(count); expect(controller.counts.pending).toBe(count)
  expect(starts).toHaveLength(Math.ceil(count / 100))
  expect(starts.map(start => start.query!.limit)).toEqual(Array.from({ length: Math.ceil(count / 100) }, (_, i) => Math.min(100, count - i * 100)))
  expect(starts.every(start => JSON.stringify(start.query!.select) === JSON.stringify(['id', 'version', 'name']))).toBe(true)
  expect(starts.flatMap(start => (start.query!.where!.id as { in: string[] }).in)).toEqual(Array.from({ length: count }, (_, i) => `w${i}`))
  expect(starts.every(start => !start.path)).toBe(true)
})
it('U08 long UTF-8 IDs respect the existing query input byte budget without truncation', async () => {
  const ids = Array.from({ length: 101 }, (_, i) => 'é'.repeat(900) + i)
  const { controller, starts } = make('id,name\n' + ids.map((id, i) => `${id},After-${i}`).join('\n'), 'update')
  await controller.prepare()
  expect(controller.counts.pending).toBe(101)
  expect(starts).toHaveLength(3)
  for (const start of starts) expect(new TextEncoder().encode(JSON.stringify(start.query)).byteLength).toBeLessThanOrEqual(64_000)
  expect(starts.flatMap(start => (start.query!.where!.id as { in: string[] }).in)).toEqual(ids)
})
it('U08 deduplicates FK reads per target and rejects unavailable ID/FK and stale CSV version', async () => {
  const write = vi.fn(async () => ({}))
  const { controller } = make('id,version,name,team_id\none,1,Changed,north\ntwo,2,Changed,north\nmissing,1,Changed,south', 'update', {
    write, request: async query => query.entity === 'team' ? { data: [{ id: 'north' }], next_cursor: null } : { data: [{ id: 'one', version: 1, name: 'Before', team_id: 'south' }, { id: 'two', version: 1, name: 'Before', team_id: 'south' }], next_cursor: null },
  })
  const spy = vi.spyOn((controller as unknown as { host: ImportHost }).host, 'request')
  await controller.prepare()
  expect(spy).toHaveBeenCalledTimes(2)
  expect(spy.mock.calls[1][0]).toEqual({ entity: 'team', select: ['id'], limit: 2, where: { id: { in: ['north', 'south'] } } })
  expect(controller.rows[0].state).toBe('pending'); expect(controller.rows[1].issues).toContainEqual({ code: 'version' }); expect(controller.rows[2].issues).toContainEqual({ code: 'reference', field: 'team_id' })
  expect(write).not.toHaveBeenCalled()
})
it.each([205, 1000])('U09 queue sends all %i rows once, >=200ms, one in flight, double-confirm guarded', async count => {
  let concurrent = 0, peak = 0, writes = 0
  const transport = host()
  const original = transport.host.write
  const { controller } = make('name\n' + Array.from({ length: count }, (_, i) => `new-${i}`).join('\n'), 'create', {
    ...transport.host, write: async (...args) => { concurrent++; peak = Math.max(peak, concurrent); writes++; await Promise.resolve(); const result = await original(...args); concurrent--; return result },
  })
  await controller.prepare()
  const first = controller.confirm(false), second = controller.confirm(false)
  expect(first).toBe(second); await first
  expect(peak).toBe(1); expect(writes).toBe(count); expect(controller.counts.succeeded).toBe(count)
  for (let i = 1; i < transport.starts.length; i++) expect(transport.starts[i].time - transport.starts[i - 1].time).toBeGreaterThanOrEqual(200)
  expect(new Set(transport.starts.map(start => start.key)).size).toBe(count)
})
it('U09 two controllers cannot own the same scope while one is paused', async () => {
  const first = make('name\none', 'create', { write: async () => { throw { status: 429 } } }).controller
  await first.prepare(); await first.confirm(false); expect(first.phase).toBe('paused')
  const second = make('name\ntwo').controller; await second.prepare()
  await expect(second.confirm(false)).rejects.toThrow('busy')
  expect(second.rows[0].attempts).toBe(0)
  second.discard()
  const third = make('name\nthird').controller; await third.prepare()
  await expect(third.confirm(false)).rejects.toThrow('busy')
})
it.each(['resolve', 'reject'] as const)('U09 own discard retains the scope lock until its in-flight write settles (%s)', async outcome => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const firstWrite = vi.fn(async () => { await pending; if (outcome === 'reject') throw new TypeError('lost'); return { id: 'saved' } })
  const first = make('name\nA\nUntouched', 'create', { write: firstWrite }).controller
  const thirdWrite = vi.fn(async () => ({ id: 'third' }))
  const third = make('name\nC', 'create', { write: thirdWrite }).controller
  await first.prepare(); await third.prepare()
  const running = first.confirm(false)
  try {
    await vi.waitFor(() => expect(firstWrite).toHaveBeenCalledOnce())
    const sentRow = first.rows[0], untouchedRow = first.rows[1]
    first.discard()
    expect(first.phase).toBe('discarded'); expect(first.rows).toEqual([])
    await expect(third.confirm(false)).rejects.toThrow('busy')
    expect(thirdWrite).not.toHaveBeenCalled(); expect(third.rows[0].attempts).toBe(0)
    release(); await running
    expect(first.phase).toBe('discarded'); expect(first.rows).toEqual([])
    expect(sentRow.state).toBe('sending'); expect(untouchedRow.attempts).toBe(0)
    expect(firstWrite).toHaveBeenCalledOnce()
    await third.confirm(false)
    expect(thirdWrite).toHaveBeenCalledOnce(); expect(third.counts.succeeded).toBe(1)
  } finally { release(); await running }
})
it('U09 busy non-owner discard retains the scope lock while the owner write is pending', async () => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const firstWrite = vi.fn(async () => { await pending; return { id: 'saved' } })
  const first = make('name\nA', 'create', { write: firstWrite }).controller
  const second = make('name\nB').controller
  const thirdWrite = vi.fn(async () => ({ id: 'third' }))
  const third = make('name\nC', 'create', { write: thirdWrite }).controller
  await first.prepare(); await second.prepare(); await third.prepare()
  const running = first.confirm(false)
  try {
    await vi.waitFor(() => expect(firstWrite).toHaveBeenCalledOnce())
    await expect(second.confirm(false)).rejects.toThrow('busy')
    second.discard()
    await expect(third.confirm(false)).rejects.toThrow('busy')
    expect(thirdWrite).not.toHaveBeenCalled(); expect(third.rows[0].attempts).toBe(0)
    release(); await running
    expect(first.counts.succeeded).toBe(1)
    await third.confirm(false)
    expect(thirdWrite).toHaveBeenCalledOnce(); expect(third.counts.succeeded).toBe(1)
  } finally { release(); await running }
})
it('U09 discarded owner finishing a delayed refetch cannot release its successor scope lock', async () => {
  let releaseSettled!: () => void, releaseWrite!: () => void
  const pendingSettled = new Promise<void>(resolve => { releaseSettled = resolve })
  const pendingWrite = new Promise<void>(resolve => { releaseWrite = resolve })
  const settled = vi.fn(async () => { await pendingSettled })
  const first = make('name\nA', 'create', { settled }).controller
  const secondWrite = vi.fn(async () => { await pendingWrite; return { id: 'second' } })
  const second = make('name\nB', 'create', { write: secondWrite }).controller
  const thirdWrite = vi.fn(async () => ({ id: 'third' }))
  const third = make('name\nC', 'create', { write: thirdWrite }).controller
  await first.prepare(); await second.prepare(); await third.prepare()
  const firstRunning = first.confirm(false)
  let secondRunning: Promise<void> | undefined
  try {
    await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce())
    first.discard()
    secondRunning = second.confirm(false)
    await vi.waitFor(() => expect(secondWrite).toHaveBeenCalledOnce())
    releaseSettled(); await firstRunning
    await expect(third.confirm(false)).rejects.toThrow('busy')
    expect(thirdWrite).not.toHaveBeenCalled(); expect(third.rows[0].attempts).toBe(0)
    releaseWrite(); await secondRunning
    await third.confirm(false)
    expect(thirdWrite).toHaveBeenCalledOnce(); expect(third.counts.succeeded).toBe(1)
  } finally { releaseSettled(); releaseWrite(); await firstRunning; await secondRunning }
})
it('U09 limiter covers preflight, fresh authority requests, writes and final refetch together', async () => {
  const transport = host(), times: number[] = []
  const { controller } = make('id,name\none,After', 'update', { ...transport.host,
    request: async query => { times.push(transport.now()); return transport.host.request(query) },
    refresh: async beforeSend => { await beforeSend?.(); times.push(transport.now()); await beforeSend?.(); times.push(transport.now()); return 'verified-scope' },
    write: async (...args) => { times.push(transport.now()); return transport.host.write(...args) },
    settled: () => { times.push(transport.now()) },
  })
  await controller.prepare(); await controller.confirm(false)
  expect(times).toHaveLength(5)
  for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(200)
})
it('U10 lost create response safely replays identical frozen body/key; one commit, no duplicate success', async () => {
  let commits = 0, calls = 0
  const attempts: unknown[] = []
  const { controller } = make('name\nNew', 'create', { write: async (_path, _method, body, key, metadata) => {
    attempts.push({ body, key }); expect(metadata?.correlationId).toBeTruthy()
    if (++calls === 1) { commits++; throw new TypeError('dropped response with secret') }
    return { id: 'confirmed' }
  } })
  await controller.prepare(); await controller.confirm(false)
  expect(controller.counts.unknown).toBe(1)
  controller.rows[0].values.name = 'tampered preview'
  controller.rows[0].createKey = 'tampered-key'; controller.rows[0].operation = 'update'; controller.rows[0].id = 'tampered-selector'
  await controller.resume()
  expect(attempts[1]).toEqual(attempts[0]); expect(attempts[1]).toMatchObject({ body: { name: 'New' } })
  expect(commits).toBe(1); expect(controller.counts.succeeded).toBe(1)
  expect(controller.rows[0].operation).toBe('create'); expect(controller.rows[0].createKey).not.toBe('tampered-key')
  await controller.resume(); expect(calls).toBe(2)
  expect(controller.csv(code => code)).not.toContain('secret')
})
it('U10 mismatched key payload is rejected without creating a new key or starting later rows', async () => {
  const { controller, starts } = make('name\nA\nB', 'create', { write: async () => { throw { status: 422, code: 'idempotency_payload_mismatch' } } })
  await controller.prepare(); await controller.confirm(false)
  expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'not_attempted'])
  expect(controller.rows[0].attempts).toBe(1); expect(starts).toHaveLength(0)
})
it('U11 original PATCH retry retains expected version and exact before image', async () => {
  const attempts: unknown[] = []; let writes = 0
  const { controller } = make('id,name\none,After', 'update', { write: async (_path, method, body) => { expect(method).toBe('PATCH'); attempts.push(body); if (++writes === 1) throw { status: 503 }; return { id: 'one' } } })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(attempts).toEqual([{ name: 'After', version: 1 }, { name: 'After', version: 1 }]); expect(controller.counts.succeeded).toBe(1)
})
it.each([['After', 'observed_match'], ['Concurrent', 'needs_review']])('U11 higher version with %s stays unknown/%s, never auto-rebases', async (name, resolution) => {
  let reads = 0, writes = 0
  const { controller } = make('id,name\none,After', 'update', {
    request: async () => ({ next_cursor: null, data: [{ id: 'one', version: ++reads === 1 ? 1 : 2, name: reads === 1 ? 'Before' : name }] }),
    write: async () => { writes++; throw new TypeError('lost') },
  })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(controller.rows[0]).toMatchObject({ state: 'unknown', resolution, expectedVersion: 1 })
  expect(writes).toBe(1)
})
it('U11 definitive 409 is rejected, not retried with a higher version', async () => {
  const write = vi.fn(async () => { throw { status: 409, code: 'version_conflict', details: { secret: 'private' } } })
  const { controller } = make('id,name\none,After', 'update', { write })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(write).toHaveBeenCalledOnce(); expect(controller.rows[0].state).toBe('rejected'); expect(controller.csv(code => code)).not.toContain('private')
})
it('U11 retry409 after reconciliation preserves unknown and re-reads instead of falsely rejecting the original', async () => {
  let reads = 0, writes = 0
  const { controller } = make('id,name\none,After', 'update', {
    request: async () => ({ next_cursor: null, data: [{ id: 'one', version: ++reads < 3 ? 1 : 2, name: reads < 3 ? 'Before' : 'After' }] }),
    write: async () => { if (++writes === 1) throw new TypeError('dropped'); throw { status: 409, code: 'version_conflict' } },
  })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(controller.rows[0].state).toBe('unknown')
  await controller.resume()
  expect(controller.rows[0]).toMatchObject({ state: 'unknown', resolution: 'observed_match', expectedVersion: 1 }); expect(writes).toBe(2)
})
it('U12 Retry-After seconds/date/malformed and bounded retries with fake clock', async () => {
  const base = Date.parse('2026-12-15T12:00:00Z')
  expect(retryAfter('2', base)).toBe(2000); expect(retryAfter('Tue, 15 Dec 2026 12:00:03 GMT', base)).toBe(3000); expect(retryAfter('bad', base)).toBe(5000)
  for (const invalid of ['-1', '1/2', '1e3', '9'.repeat(400)]) expect(retryAfter(invalid, base)).toBe(5000)
  let writes = 0
  const transport = host({ write: async () => { writes++; throw { status: 429, retryAfter: '3' } } }), refreshStarts: number[] = [], refreshList: number[] = []
  transport.host.refresh = async beforeSend => { await beforeSend?.(); refreshStarts.push(transport.now()); await beforeSend?.(); return 'verified-scope' }
  transport.host.settled = () => { refreshList.push(transport.now()) }
  const { controller } = make('name\nA\nB', 'create', transport.host)
  await controller.prepare(); await controller.confirm(false); expect(controller.phase).toBe('paused'); expect(writes).toBe(1)
  const deadline = controller.retryAt
  expect(refreshList[0]).toBeGreaterThanOrEqual(deadline)
  await controller.resume(); expect(transport.now()).toBeGreaterThanOrEqual(3000); expect(writes).toBe(2)
  expect(refreshStarts[1]).toBeGreaterThanOrEqual(deadline)
  await controller.resume(); expect(writes).toBe(3); expect(controller.phase).toBe('stopped')
  expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'not_attempted'])
})
it('U12 Stop after a definitive429 retains its rejection and only untouched rows are not_attempted', async () => {
  const { controller } = make('name\nA\nB', 'create', { write: async () => { throw { status: 429, retryAfter: '3' } } })
  await controller.prepare(); await controller.confirm(false); controller.stop()
  expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'not_attempted'])
  expect(controller.rows[0]).toMatchObject({ attempts: 1, errorCode: 'rate_limit' })
})
it('U12 network unknown has at most two retries and never becomes a fake rejection/success', async () => {
  const write = vi.fn(async () => { throw new TypeError('offline') })
  const { controller } = make('name\nA', 'create', { write })
  await controller.prepare(); await controller.confirm(false)
  for (let i = 0; i < 5; i++) await controller.resume()
  expect(write).toHaveBeenCalledTimes(3); expect(controller.rows[0]).toMatchObject({ state: 'unknown', resolution: 'needs_review' })
})
it('U12 thirty-second client timeout leaves an unknown outcome, not a rollback', async () => {
  vi.useFakeTimers()
  try {
    const write = vi.fn((_path: string, _method: string, _body?: unknown, _key?: string, metadata?: WriteMetadata) => new Promise((_resolve, reject) => metadata!.signal!.addEventListener('abort', () => reject(new TypeError('timeout')))))
    const { controller } = make('name\nTimeout', 'create', { write })
    await controller.prepare(); const running = controller.confirm(false)
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(30_000); await running
    expect(controller.rows[0].state).toBe('unknown'); expect(controller.phase).toBe('paused')
  } finally { vi.useRealTimers() }
})
it.each([401, 403])('U13 authorization %i stops further sends, invokes denial and keeps exact outcomes', async status => {
  const write = vi.fn(async () => { throw { status, code: 'permission_denied' } }), denied = vi.fn()
  const { controller } = make('name\nA\nB', 'create', { write, onDenied: denied })
  await controller.prepare(); await controller.confirm(false)
  expect(write).toHaveBeenCalledOnce(); expect(denied).toHaveBeenCalledOnce(); expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'not_attempted'])
})
it('U13 scope guard runs after limiter wait and stale callbacks cannot publish in a new scope', async () => {
  let scope: string | undefined = 'verified-scope', release!: (value: object) => void
  const write = vi.fn(() => new Promise<object>(resolve => { release = resolve }))
  const { controller } = make('name\nA\nB', 'create', { current: () => scope, write })
  await controller.prepare(); const running = controller.confirm(false)
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
  scope = 'foreign-scope'; release({ id: 'old-private-id' }); await running
  expect(controller.phase).toBe('discarded'); expect(controller.rows).toEqual([]); expect(write).toHaveBeenCalledOnce()
  expect(() => controller.csv(code => code)).toThrow('authority')
  const later = make('id,name\none,C', 'update', { current: () => 'verified-scope', wait: async () => { throw new Error('test wait') } }).controller
  await expect(later.prepare()).rejects.toThrow()
})
it('U13 invalidation during a slot wait prevents even the first send', async () => {
  let scope = 'verified-scope', calls = 0
  const write = vi.fn(async () => ({}))
  const { controller } = make('name\nA', 'create', { current: () => scope, write, wait: async () => { if (++calls === 1) scope = 'different' } })
  await controller.prepare(); await controller.confirm(false)
  expect(write).not.toHaveBeenCalled(); expect(controller.rows).toEqual([])
})
it('U13 routine authority refresh blocks starts, retains the frozen plan and continues only in the same scope', async () => {
  const transport = host(), times: number[] = []
  let pendingUntil = 0
  const { controller } = make('name\nA\nB\nC', 'create', { ...transport.host, pending: () => transport.now() < pendingUntil,
    write: async (...args) => { times.push(transport.now()); if (times.length === 1) pendingUntil = transport.now() + 350; return transport.host.write(...args) },
  })
  await controller.prepare(); await controller.confirm(false)
  expect(controller.phase).toBe('completed'); expect(controller.counts.succeeded).toBe(3)
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(350)
  pendingUntil = transport.now() + 100
  expect(() => controller.csv(code => code)).toThrow('authority_pending')
  expect(controller.rows).toHaveLength(3)
})
it('U14 partial rejection, skip, unchanged and Stop retain all records; in-flight settles', async () => {
  let release!: () => void, calls = 0
  const settled = vi.fn()
  const { controller } = make('id,name,amount\n,A,\none,After,\ntwo,,\n,B,not-number\n,C,', 'mixed', {
    settled, write: async () => { if (++calls === 1) throw { status: 400, code: 'validation_error' }; await new Promise<void>(resolve => { release = resolve }); return { id: 'saved' } },
  })
  await controller.prepare(); expect(controller.counts.unchanged).toBe(1)
  await expect(controller.confirm(false)).rejects.toThrow('invalid_rows')
  const running = controller.confirm(true); await vi.waitFor(() => expect(calls).toBe(2))
  controller.stop(); expect(controller.counts.sending).toBe(1); release(); await running
  expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'succeeded', 'unchanged', 'excluded', 'not_attempted'])
  expect(Object.values(importCounts(controller.rows)).reduce((a, b) => a + b, 0)).toBe(5); expect(settled).toHaveBeenCalledOnce()
})
it('U14 Stop during an in-flight unknown PATCH reconciliation preserves the original unknown', async () => {
  let reads = 0, release!: (value: any) => void
  const write = vi.fn(async () => { throw new TypeError('dropped') })
  const { controller } = make('id,name\none,After', 'update', { write, request: async () => {
    if (++reads === 1) return { data: [{ id: 'one', version: 1, name: 'Before' }], next_cursor: null }
    return new Promise(resolve => { release = resolve })
  } })
  await controller.prepare(); await controller.confirm(false)
  const retry = controller.resume(); await vi.waitFor(() => expect(reads).toBe(2)); controller.stop()
  release({ data: [{ id: 'one', version: 1, name: 'Before' }], next_cursor: null }); await retry
  expect(controller.phase).toBe('stopped'); expect(controller.rows[0]).toMatchObject({ state: 'unknown', attempts: 1 }); expect(write).toHaveBeenCalledOnce()
})
it('U14 Stop before a queued create replay preserves unknown instead of reporting not_attempted', async () => {
  const transport = host(), wait = transport.host.wait!, write = vi.fn(async () => { throw new TypeError('dropped') })
  let controller: ImportController
  transport.host.wait = async ms => { if (controller?.phase === 'running' && controller.rows[0].state === 'pending' && controller.rows[0].attempts === 1) controller.stop(); await wait(ms) }
  controller = make('name\nA', 'create', { ...transport.host, write }).controller
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(controller.phase).toBe('stopped'); expect(controller.rows[0]).toMatchObject({ state: 'unknown', attempts: 1 }); expect(write).toHaveBeenCalledOnce()
})
it('U16 authority refresh changes invalidate preview and never send stale values', async () => {
  const write = vi.fn(async () => ({}))
  const { controller } = make('name\nA', 'create', { write, refresh: async () => 'new-model-mask' })
  await controller.prepare(); await expect(controller.confirm(false)).rejects.toThrow('authority')
  expect(write).not.toHaveBeenCalled(); expect(controller.phase).toBe('discarded')
  const { model, caps } = fixture(), first = importFingerprint(model, caps, 'a', 'worker', 'actor')
  caps.entities.worker.writable = ['name']
  expect(importFingerprint(model, caps, 'a', 'worker', 'actor')).not.toBe(first)
  expect(importFingerprint(model, caps, 'b', 'worker', 'actor')).not.toBe(first)
})

it('C6 F01 lost create then replay429 then Stop stays unverified in counts and CSV', async () => {
  const write = vi.fn(async () => { if (write.mock.calls.length === 1) throw new TypeError('lost'); throw { status: 429, retryAfter: '0' } })
  const { controller } = make('name\nA\nB', 'create', { write })
  await controller.prepare(); await controller.confirm(false); await controller.resume(); controller.stop()
  expect(write).toHaveBeenCalledTimes(2)
  expect(write.mock.calls[1].slice(0, 4)).toEqual(write.mock.calls[0].slice(0, 4))
  expect(controller.rows.map(row => row.state)).toEqual(['unknown', 'not_attempted'])
  expect(controller.counts).toMatchObject({ unknown: 1, rejected: 0, not_attempted: 1 })
  const csv = controller.csv(code => code)
  expect(csv).toContain('"unknown"'); expect(csv).not.toContain('"rejected"')
})
it('C6 F01 lost create then replay429 exhaustion stays unknown/needs_review', async () => {
  const write = vi.fn(async () => { if (write.mock.calls.length === 1) throw new TypeError('lost'); throw { status: 429, retryAfter: '0' } })
  const { controller } = make('name\nA\nB', 'create', { write })
  await controller.prepare(); await controller.confirm(false)
  await controller.resume(); await controller.resume(); await controller.resume()
  expect(write).toHaveBeenCalledTimes(3)
  expect(controller.rows[0]).toMatchObject({ state: 'unknown', resolution: 'needs_review', attempts: 3 })
  expect(controller.rows[1].state).toBe('not_attempted')
  expect(controller.counts.rejected).toBe(0)
})
it.each([400, 404, 422, 503, undefined])('C6 F01 lost create then failed replay %s stays unknown', async status => {
  const write = vi.fn(async () => { if (write.mock.calls.length === 1 || status === undefined) throw new TypeError('lost'); throw { status, code: 'validation_error' } })
  const { controller } = make('name\nA\nB', 'create', { write })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(write).toHaveBeenCalledTimes(2)
  expect(controller.rows[0].state).toBe('unknown')
  expect(controller.phase).toBe('paused'); expect(controller.rows[1].attempts).toBe(0)
  expect(controller.counts.rejected).toBe(0)
})
it.each([401, 403])('C6 F01 lost create then replay %i stops for authority and stays unknown', async status => {
  const denied = vi.fn(), write = vi.fn(async () => { if (write.mock.calls.length === 1) throw new TypeError('lost'); throw { status } })
  const { controller } = make('name\nA\nB', 'create', { write, onDenied: denied })
  await controller.prepare(); await controller.confirm(false); await controller.resume()
  expect(write).toHaveBeenCalledTimes(2); expect(denied).toHaveBeenCalledOnce()
  expect(controller.phase).toBe('stopped'); expect(controller.reason).toBe('authority')
  expect(controller.rows.map(row => row.state)).toEqual(['unknown', 'not_attempted'])
  expect(controller.counts.rejected).toBe(0)
})
it('C6 F01 fresh create429 then Stop remains rejected', async () => {
  const write = vi.fn(async () => { throw { status: 429, retryAfter: '0' } })
  const { controller } = make('name\nA\nB', 'create', { write })
  await controller.prepare(); await controller.confirm(false); controller.stop()
  expect(write).toHaveBeenCalledOnce()
  expect(controller.rows.map(row => row.state)).toEqual(['rejected', 'not_attempted'])
})
it('C6 F04 all-empty ragged record rejects the entire file before any writes', () => {
  const write = vi.fn(async () => ({}))
  expect(() => make('name,code\nGood,A\n,,', 'create', { write })).toThrow('ragged')
  expect(write).not.toHaveBeenCalled()
})
it('C6 F04 truly blank line retains its skippable empty_record error', async () => {
  const write = vi.fn(async () => ({}))
  const { controller } = make('name,code\nGood,A\n\nOther,B', 'create', { write })
  await controller.prepare()
  expect(controller.rows[1]).toMatchObject({ state: 'invalid', issues: expect.arrayContaining([{ code: 'empty_record' }]) })
  expect(write).not.toHaveBeenCalled()
  await controller.confirm(true)
  expect(controller.rows.map(row => row.state)).toEqual(['succeeded', 'excluded', 'succeeded'])
  expect(write).toHaveBeenCalledTimes(2)
})

it.each(['organization', 'generation'])('C9e isolated authority guard discards a running plan on %s switch without UI unmount', async change => {
  let scope = 'org-a:generation-1', release!: () => void, entered!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const transport = host(), wait = transport.host.wait!
  const write = vi.fn(transport.host.write)
  const { controller } = make('name\nA\nB\nC', 'create', { ...transport.host, current: () => scope, refresh: async () => scope, write,
    wait: async ms => {
      if (write.mock.calls.length === 1) { entered(); await new Promise<void>(resolve => { release = resolve }) }
      await wait(ms)
    },
  })
  controller.fileByteHash = 'synthetic-file-hash'
  const discarded = vi.spyOn(controller, 'discard')
  await controller.prepare()
  const running = controller.confirm(false)
  await waiting
  expect(controller.phase).toBe('running'); expect(discarded).not.toHaveBeenCalled()
  expect(controller.planHash).toBeTruthy(); expect(controller.fileByteHash).toBe('synthetic-file-hash')
  const rows = [...controller.rows]
  expect(rows.map(row => row.attempts)).toEqual([1, 0, 0])
  expect(rows.map(row => row.attemptHistory?.length ?? 0)).toEqual([1, 0, 0])
  scope = change === 'organization' ? 'org-b:generation-1' : 'org-a:generation-2'
  release(); await running
  expect(write).toHaveBeenCalledOnce()
  expect(rows.map(row => row.attempts)).toEqual([1, 0, 0])
  expect(rows.map(row => row.attemptHistory?.length ?? 0)).toEqual([1, 0, 0])
  // guard discards (:64); run resolves after discard (:268); discard clears the plan (:327-330).
  expect(discarded).toHaveBeenCalledOnce(); expect(controller.phase).toBe('discarded')
  expect(controller.rows).toEqual([]); expect(controller.planHash).toBeUndefined(); expect(controller.fileByteHash).toBeUndefined()
  expect(() => controller.csv(code => code)).toThrowError(new ImportError('authority'))
})
it('U09 write starts keep >=200ms spacing even when row bookkeeping consumes time after the slot grant', async () => {
  let time = 0, sending = 0
  const starts: number[] = []
  const { controller } = make('name\n' + Array.from({ length: 12 }, (_, i) => `lag-${i}`).join('\n'), 'create', {
    now: () => time, wait: async ms => { time += ms },
    changed: () => { if (controller.rows.some(row => row.state === 'sending') && sending++ % 2 === 0) time += 40 },
    write: async path => { starts.push(time); return { id: path.split('/').at(-1) ?? 'id' } },
  })
  await controller.prepare()
  await controller.confirm(false)
  expect(starts).toHaveLength(12)
  for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(200)
})
it('U09 any 1000 ms window holds at most 5 starts with a 50 ms reserve (reads, refresh and writes)', async () => {
  let time = 0
  const starts: number[] = []
  const { controller } = make('name\n' + Array.from({ length: 14 }, (_, i) => `win-${i}`).join('\n'), 'create', {
    now: () => time, wait: async ms => { time += ms },
    write: async path => { starts.push(time); return { id: path.split('/').at(-1) ?? 'id' } },
  })
  await controller.prepare()
  await controller.confirm(false)
  expect(starts).toHaveLength(14)
  // 200 ms spacing alone would allow 6 starts exactly 1000 ms apart.
  for (let i = 5; i < starts.length; i++) expect(starts[i] - starts[i - 5]).toBeGreaterThanOrEqual(1050)
})
