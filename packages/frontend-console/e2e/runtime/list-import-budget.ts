import type { Plugin } from 'vite'
import { resolve } from 'node:path'
import { assertConsoleBundle, budgetConsoleDirectory } from './list-build'

/** Local acceptance build only: supply the existing ImportHost clock seam.
 * No scheduler, timer, request payload, or product source is changed.
 * Read/refresh/settled callbacks follow slot's lastStart = now() directly.
 * Write adds exactly one host.now() for attempt.startedAt before its callback
 * (import-controller.ts:78,210,216); attribute the preceding sample to the slot.
 */
export function importBudgetProbe(): Plugin {
  return {
    name: 'e2e-import-host-budget', enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/console-generated/src/import-dialog.tsx')) return
      const substitutions = [
        ['refresh: beforeSend => latest.current.authority.refresh(beforeSend)', 'refresh: beforeSend => latest.current.authority.refresh(async () => { await beforeSend?.(); (globalThis as any).__c2aBudgetProbe.grant("authority-read") })'],
        ['request: query => latest.current.request(query)', 'request: query => { (globalThis as any).__c2aBudgetProbe.grant("preflight-read"); return latest.current.request(query) }'],
        ['write: (...args) => latest.current.write(...args)', 'write: (...args) => { (globalThis as any).__c2aBudgetProbe.grant("write"); return latest.current.write(...args) }'],
        ['settled: () => latest.current.settled()', 'settled: () => { (globalThis as any).__c2aBudgetProbe.grant("final-refetch"); return latest.current.settled() }'],
        ['rootLimit: props.model.limits.root,', 'now: () => (globalThis as any).__c2aBudgetProbe.now(), rootLimit: props.model.limits.root,'],
      ]
      for (const [from, to] of substitutions) {
        if (source.split(from).length !== 2) throw new Error(`Import host probe anchor changed: ${from}`)
        source = source.replace(from, to)
      }
      return source
    },
  }
}

/** Runs before the app. Every browser fetch remains visible, including ambient traffic. */
export function installImportBudgetProbe() {
  type Clock = { at: number; monotonic: number; sample: number }
  type Grant = Clock & { kind: string; index: number; attemptStarted?: Clock }
  const samples: Clock[] = [], grants: Grant[] = []
  const fetches: { path: string; method: string; body: any; at: number; monotonic: number; grant: number | null; kind: string }[] = []
  let pending: Grant | undefined
  const errors: string[] = []
  ;(window as any).__c2aBudgetProbe = {
    samples, grants, fetches, errors,
    now() {
      const at = Date.now()
      samples.push({ at, monotonic: performance.now(), sample: samples.length })
      return at
    },
    grant(kind: string) {
      if (pending) errors.push(`Unconsumed slot ${pending.index}`)
      const attemptStarted = kind === 'write' ? samples.at(-1) : undefined
      const clock = samples.at(kind === 'write' ? -2 : -1)
      if (!clock) { errors.push('Host callback without scheduler clock'); return }
      pending = { ...clock, kind, index: grants.length, ...(attemptStarted ? { attemptStarted } : {}) }
      grants.push(pending)
    },
  }
  const nativeFetch = window.fetch
  window.fetch = function(input, init) {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    const path = url.pathname, method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    let body: any = null
    if (typeof init?.body === 'string') { try { body = JSON.parse(init.body) } catch { body = init.body } }
    // Host callback provenance plus path/body, never a broad measurement time range:
    // readIds -> /query where.id.in; refresh -> /me then console-model;
    // write -> entity POST/PATCH; settled -> list /query without where.id.in.
    const matches = pending && (
      pending.kind === 'preflight-read' && path === '/query' && Array.isArray(body?.where?.id?.in) ||
      pending.kind === 'authority-read' && (path === '/me' && url.searchParams.get('scope') === 'organization' || /^\/o\/[^/]+\/console-model$/.test(path)) ||
      pending.kind === 'write' && /^\/api\/(worker|team)(\/|$)/.test(path) && ['POST', 'PATCH'].includes(method) ||
      pending.kind === 'final-refetch' && path === '/query' && !body?.where?.id?.in
    )
    fetches.push({ path: `${path}${url.search}`, method, body, at: Date.now(), monotonic: performance.now(), grant: matches ? pending!.index : null, kind: matches ? pending!.kind : 'ambient' })
    if (matches) pending = undefined
    return nativeFetch.call(window, input, init)
  }
}

if (process.argv[1] === import.meta.filename) {
  const { build } = await import('vite')
  const { cpSync, mkdirSync, readFileSync, writeFileSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const { CONSOLE_SHA_MARKER, consoleArtifactsSHA, readConsoleArtifacts } = await import('../../../core/src/console-build')
  const root = resolve(import.meta.dirname, '../..'), repository = resolve(root, '../..'), directory = budgetConsoleDirectory
  // This path is also runnable on a fresh checkout, before console:build.
  execFileSync('bun', ['packages/frontend-console/generate-routes.ts'], { cwd: repository, stdio: 'inherit' })
  execFileSync('bun', ['run', '--cwd', 'packages/ui', 'build'], { cwd: repository, stdio: 'inherit' })
  await build({ root, plugins: [importBudgetProbe()], build: { outDir: directory, emptyOutDir: true } })
  // Same upload-tree completion and metadata stamping as scripts/build-console.ts.
  mkdirSync(resolve(directory, 'locales'), { recursive: true })
  for (const locale of ['en', 'cs']) cpSync(resolve(root, `src/locales/${locale}.json`), resolve(directory, `locales/${locale}.json`))
  cpSync(resolve(repository, 'LICENSE'), resolve(directory, 'LICENSE'))
  cpSync(resolve(repository, 'packages/plugins/console/NOTICE'), resolve(directory, 'NOTICE'))
  mkdirSync(resolve(directory, 'licenses/alata'), { recursive: true })
  cpSync(resolve(repository, 'packages/ui/src/assets/fonts/OFL.txt'), resolve(directory, 'licenses/alata/OFL.txt'))
  const files = await readConsoleArtifacts(directory), sha = consoleArtifactsSHA(files)
  for (const [name, bytes] of files) if (name.endsWith('.html') && bytes.includes(CONSOLE_SHA_MARKER)) writeFileSync(resolve(directory, name), Buffer.from(bytes.toString('latin1').replaceAll(CONSOLE_SHA_MARKER, sha), 'latin1'))
  const { version } = JSON.parse(readFileSync(resolve(repository, 'packages/plugins/package.json'), 'utf8'))
  writeFileSync(resolve(directory, 'build-meta.json'), JSON.stringify({ version, sha, sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', cwd: repository }).trim(), builtAt: new Date().toISOString() }) + '\n')
  assertConsoleBundle(directory, true)
}
