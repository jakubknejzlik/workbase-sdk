// #404: contextual-delete reproduction, arm A (wrangler dev) vs arm B (direct Miniflare).
// Builds the console itself, then runs N sequential no-retry runs per arm/cell.
// Usage: bun scripts/proxy-investigation.ts <output-dir> [runs-per-cell=10]
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const output = resolve(process.argv[2] ?? '')
if (!process.argv[2]) throw new Error('usage: proxy-investigation.ts <output-dir> [runs]')
const runs = Number(process.argv[3] ?? 10)
const cells = ['en/1280', 'cs/1280'], arms = ['A', 'B']
const frontend = 'packages/frontend-console', config = 'playwright.detail-context-actions.config.ts'
mkdirSync(output, { recursive: true })
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
execFileSync('bun', ['run', 'console:build'], { stdio: 'inherit' })
const playwright = (args: string[], env: Record<string, string> = {}) => spawnSync('bun', ['x', '--no-install', 'playwright', 'test', '-c', config, ...args],
  { cwd: frontend, encoding: 'utf8', env: { ...process.env, DETAIL_CONTEXT_CAPTURES: join(output, 'captures'), ...env } })

// AC1: each cell (unanchored --grep) must list exactly one test.
for (const cell of cells) {
  const listed = playwright(['--list', '--grep', cell]).stdout
  if (!/Total: 1 test in 1 file/.test(listed)) throw new Error(`--list --grep "${cell}" is not exactly 1 test:\n${listed}`)
}
const counts: Record<string, { pass: number; fail: number; http500: number; excluded: number }> = {}
const results: unknown[] = []
for (const arm of arms) for (const cell of cells) {
  const key = `${arm} ${cell}`
  counts[key] = { pass: 0, fail: 0, http500: 0, excluded: 0 }
  for (let run = 1; run <= runs; run++) {
    const started = Date.now()
    const result = playwright(['--retries', '0', '--workers', '1', '--grep', cell], { W29_ARM: arm === 'B' ? 'miniflare' : 'wrangler' })
    const text = `${result.stdout}\n${result.stderr}`
    const qualification = /Neutral Worker (not ready|exited)|harness_port_in_use/.test(text)
    const http500 = /Network connection lost|(?:\b|status[ :=]+)500\b.*\/query|\/query.*\b500\b/.test(text)
    const status = result.status === 0 ? 'pass' : qualification ? 'excluded' : 'fail'
    if (status === 'pass') counts[key].pass++
    else if (status === 'excluded') counts[key].excluded++
    else { counts[key].fail++; if (http500) counts[key].http500++ }
    results.push({ arm, cell, run, status, http500, ms: Date.now() - started })
    console.log(`${key} run ${run}/${runs}: ${status}${http500 ? ' (HTTP 500 / Network connection lost)' : ''}`)
    if (status !== 'pass') {
      const dir = join(output, `${arm}-${cell.replace('/', '-')}-${run}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'playwright.log'), text)
      // Retained failure artifacts: worker.log, process events, UserWorker-side output, trace.
      const results = join(process.env.TMPDIR ?? tmpdir(), 'detail-context-actions-results')
      if (existsSync(results)) cpSync(results, join(dir, 'results'), { recursive: true })
    }
  }
}
writeFileSync(join(output, 'summary.json'), JSON.stringify({ commit, runsPerCell: runs, counts, results }, null, 2) + '\n')
console.log(`\n#404 summary (commit ${commit}, ${runs} runs per arm/cell, no retries)`)
console.table(counts)

// Guard: an arm/cell without a single counted run is inconclusive, not a result.
const empty = Object.entries(counts).filter(([, c]) => c.pass + c.fail === 0).map(([k]) => k)
if (empty.length) {
  console.error(`#404 inconclusive: 0 counted runs for ${empty.join(', ')} (all excluded by qualification)`)
  process.exit(1)
}
