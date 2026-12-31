import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * SDK CI runs List v2 acceptance as contiguous parts in separate jobs.
 * Playwright --shard is not used: some suites replace the runtime data, and the
 * tests written after them rely on it. A part therefore starts where the serial
 * run has the same data: the baseline fixture, or a suite that seeds its own.
 */
const starts = [
  { file: 'list-v2-acceptance.spec.ts', title: '' }, // baseline fixture, set up by the file
  { file: 'list-v2-acceptance.spec.ts', title: '#265 tabs reveal' }, // same fixture, second half
  { file: 'list-v2-acceptance.spec.ts', title: 'Export multi-page runtime › ' }, // seeds the multi-page fixture used by the tests after it
  { file: 'list-v2-acceptance.spec.ts', title: 'UI4 B10 multi-page 453 display supplement › ' }, // seeds the same fixture again, like every suite after it
]
export const partCount = starts.length

/** `file › suite › title`, without the source position. */
const identity = (line: string) => line.replace(/^(\S+?\.spec\.ts):\d+:\d+ › /, '$1 › ')
export function parseListing(output: string) {
  const tests = output.split('\n').map(line => line.trim()).filter(line => /^\S+?\.spec\.ts:\d+:\d+ › /.test(line)).map(identity)
  const total = Number(/^Total: (\d+) tests? in /m.exec(output)?.[1])
  if (!tests.length || tests.length !== total) throw new Error(`Test listing incomplete: ${tests.length} of ${total} tests`)
  if (new Set(tests).size !== total) throw new Error('Test listing has duplicate titles')
  return tests
}

/** Other files have their own runtime; they join the last, shortest part. */
export function splitParts(tests: string[]) {
  const file = starts[0].file, main = tests.filter(test => test.startsWith(`${file} › `)), others = tests.filter(test => !main.includes(test))
  const cuts = starts.map(start => main.findIndex(test => test.startsWith(`${file} › ${start.title}`)))
  if (cuts[0] !== 0 || cuts.some((cut, index) => index > 0 && cut <= cuts[index - 1])) throw new Error(`List v2 part boundaries not found in order: ${cuts.join(', ')}`)
  return cuts.map((cut, index) => index === cuts.length - 1 ? [...others, ...main.slice(cut)] : main.slice(cut, cuts[index + 1]))
}

if (import.meta.main) {
  const part = Number(process.argv[2]), output = process.env.LIST_V2_OUTPUT
  if (process.argv.length !== 3 || !Number.isInteger(part) || part < 1 || part > partCount || !output) throw new Error(`Usage: LIST_V2_OUTPUT=<directory> bun scripts/list-v2-parts.ts <1-${partCount}>`)
  const playwright = ['x', '--no-install', 'playwright', 'test', '--config', 'packages/frontend-console/playwright.list-v2.config.ts']
  const listing = spawnSync('bun', [...playwright, '--list', '--reporter=list'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } })
  if (listing.status !== 0) throw new Error(`Test listing failed:\n${listing.stdout}${listing.stderr}`)
  const all = parseListing(listing.stdout), selected = splitParts(all)[part - 1]
  mkdirSync(resolve(output), { recursive: true })
  // The merge step compares every part with this full list.
  writeFileSync(join(resolve(output), 'part.json'), JSON.stringify({ part, partCount, all, selected }, null, 2) + '\n')
  const list = join(resolve(output), 'part-tests.txt')
  writeFileSync(list, selected.join('\n') + '\n')
  console.log(`[list-v2] part ${part}/${partCount}: ${selected.length} of ${all.length} tests`)
  process.exitCode = spawnSync('bun', [...playwright, '--test-list', list], { stdio: 'inherit' }).status ?? 1
}
