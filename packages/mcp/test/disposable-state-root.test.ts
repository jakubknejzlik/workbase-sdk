import { spawn, type SpawnOptions } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defineInstance } from '@workbasehq/core/config'
import { initialSchema } from '@workbasehq/core/migrations/schema'
import { registerTempDir, cleanupTempDir } from '../../../scripts/lib/test-temp-dir.mjs'

vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>()
  // Exercise child cwd/path resolution without Wrangler's network listeners.
  // Replay the generated SQL into a synthetic disposable database instead.
  const executor = `
    import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
    import { dirname, join, resolve } from 'node:path'
    import { DatabaseSync } from 'node:sqlite'
    const args = process.argv.slice(1)
    const value = flag => args[args.indexOf(flag) + 1]
    const configPath = value('--config')
    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    writeFileSync(process.env.WRANGLER_LOG_PATH, 'synthetic migration log')
    const migrations = resolve(dirname(configPath), config.d1_databases[0].migrations_dir)
    const persistence = join(value('--persist-to'), 'v3', 'd1')
    mkdirSync(persistence, { recursive: true })
    const db = new DatabaseSync(join(persistence, '0'.repeat(64) + '.sqlite'))
    try {
      for (const name of readdirSync(migrations).sort()) db.exec(readFileSync(join(migrations, name), 'utf8'))
    } finally { db.close() }
  `
  return { ...original, spawn: vi.fn((command: string, args: readonly string[], options: SpawnOptions) =>
    original.spawn(command, ['--input-type=module', '-e', executor, ...args.slice(1)], options)) }
})

let root: string | undefined
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  if (root) cleanupTempDir(root)
  root = undefined
})

it.each(['relative', 'absolute'])('applies a disposable migration with %s state root and absolute Wrangler paths', async kind => {
  // Keep the relative case below startup cwd so resolving it twice cannot succeed.
  root = registerTempDir(await mkdtemp(join(process.cwd(), '.mcp-state-root-')))
  const expectedRoot = join(root, '.inbox', 'mcp-state')
  vi.stubEnv('WORKBASE_MCP_STATE_ROOT', kind === 'relative' ? `./${relative(process.cwd(), expectedRoot)}` : expectedRoot)
  vi.resetModules()
  const { applyDisposable, stateRoot } = await import('../src/disposable')
  const { expectedSnapshot } = await import('../src/offline')
  const config = defineInstance({ id: 'state_root_fixture', revision: 1, roles: ['owner'], entities: {}, permissions: {} })
  const bundle = { config, migrations: [{ name: '0001_initial.sql', sql: initialSchema(config) }], indexes: [], fingerprint: '', guards: {} }
  const prepared = { target: config, indexes: [], sql: '' }
  const result = await applyDisposable(bundle, prepared, await expectedSnapshot(bundle, prepared), true)

  expect(result).toMatchObject({ verified: true, diffs: [], directory: expect.any(String) })
  expect(stateRoot).toBe(expectedRoot)
  const scratch = result.directory!
  expect(isAbsolute(scratch)).toBe(true)
  expect(scratch.startsWith(join(expectedRoot, 'proposal-'))).toBe(true)
  expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1)
  const [, args, options] = vi.mocked(spawn).mock.calls[0]!
  const configPath = args![args!.indexOf('--config') + 1]!
  const persistencePath = args![args!.indexOf('--persist-to') + 1]!
  const logPath = options!.env!.WRANGLER_LOG_PATH!
  expect(options!.cwd).toBe(scratch)
  for (const path of [configPath, persistencePath, logPath]) {
    expect(isAbsolute(path)).toBe(true)
    expect(resolve(scratch, path)).toBe(path)
  }
  expect(configPath).toBe(join(scratch, 'wrangler.json'))
  expect(persistencePath).toBe(join(scratch, 'persist'))
  expect(logPath).toBe(join(scratch, 'wrangler.log'))
  expect(await readFile(logPath, 'utf8')).toBe('synthetic migration log')
  expect(JSON.parse(await readFile(configPath, 'utf8')).d1_databases[0].binding).toBe('DB')
})

it('retains the default state root when the environment variable is unset', async () => {
  vi.stubEnv('WORKBASE_MCP_STATE_ROOT', undefined)
  vi.resetModules()
  const { stateRoot } = await import('../src/disposable')
  expect(stateRoot).toBe('/tmp/codex/mcp-state')
})
