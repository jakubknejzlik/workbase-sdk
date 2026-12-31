import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { cleanupTempDir, registerTempDir } from '../lib/test-temp-dir.mjs'
import { parseListing, partCount, splitParts } from '../list-v2-parts'
import { mergeListV2Evidence } from '../merge-list-v2-evidence'

const main = 'list-v2-acceptance.spec.ts'
const all = [
  'list-import-acceptance.spec.ts › import', `${main} › paging`, `${main} › search`, `${main} › #265 tabs reveal: en`, `${main} › export`,
  `${main} › Export multi-page runtime › rows`, `${main} › after the multi-page runtime`, `${main} › UI4 B10 multi-page 453 display supplement › labels`,
]
let root: string, source: string, destination: string
beforeEach(() => {
  root = registerTempDir(mkdtempSync(join(tmpdir(), 'list-parts-'))); source = join(root, 'parts'); destination = join(root, 'merged')
  splitParts(all).forEach((selected, index) => writePart(index + 1, selected))
  mkdirSync(join(source, 'list-v2-extras/shared-parity'), { recursive: true })
  writeFileSync(join(source, 'list-v2-extras/shared-parity/list.png'), 'parity')
})
afterEach(() => cleanupTempDir(root))

function writePart(part: number, selected: string[], ran = selected, overrides: Record<string, unknown> = {}) {
  const directory = join(source, `list-v2-part-${part}`), json = (name: string, value: unknown) => writeFileSync(join(directory, name), JSON.stringify(value))
  rmSync(directory, { recursive: true, force: true }); mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${part}.png`), `capture ${part}`)
  json('part.json', { part, partCount, all, selected })
  json('measure.json', { part })
  json('manifest.json', {
    provenance: { run: { commit: 'abc' } }, checks: Object.fromEntries(ran.map(title => [title, { status: 'passed' }])),
    captures: { [part]: { relativePath: `${part}.png`, sha256: createHash('sha256').update(`capture ${part}`).digest('hex') } }, ...overrides,
  })
  const suite = (titles: string[], file: string) => ({ title: file, file, specs: titles.map(title => ({ title, tests: [{ results: [{}] }] })) })
  const files = [...new Set(ran.map(title => title.split(' › ')[0]))]
  json('results.json', { errors: [], stats: { expected: ran.length, startTime: 'now' }, suites: files.map(file => {
    const parts = ran.filter(title => title.startsWith(`${file} › `)).map(title => title.split(' › ').slice(1))
    return { ...suite(parts.filter(path => path.length === 1).map(path => path[0]), file), suites: parts.filter(path => path.length === 2).map(([title, name]) => suite([name], title)).map(nested => ({ ...nested, file })) }
  }) })
}

it('starts parts only where the runtime data is the same as in a serial run', () => {
  const parts = splitParts(all)
  expect(parts).toEqual([all.slice(1, 3), all.slice(3, 5), all.slice(5, 7), [all[0], ...all.slice(7)]])
  expect(() => splitParts(all.filter(title => !title.includes('#265')))).toThrow('boundaries not found')
  expect(() => splitParts([...all.slice(5), ...all.slice(0, 5)])).toThrow('boundaries not found')
})
it('reads the Playwright listing and rejects an incomplete or ambiguous one', () => {
  const line = (title: string) => `  ${title.replace('.spec.ts', '.spec.ts:10:3')}`
  expect(parseListing([...all.map(line), `Total: ${all.length} tests in 2 files`].join('\n'))).toEqual(all)
  expect(() => parseListing([...all.map(line), 'Total: 9 tests in 2 files'].join('\n'))).toThrow('incomplete')
  expect(() => parseListing([line(all[0]), line(all[0]), 'Total: 2 tests in 1 file'].join('\n'))).toThrow('duplicate')
})
it('merges all parts and the extras into one verified tree', () => {
  // Two parts and the extras share a directory. CI runs the script with Bun, whose copy differs from Node's.
  for (const part of [1, 2]) { const shared = join(source, `list-v2-part-${part}/shared-parity`); mkdirSync(shared); writeFileSync(join(shared, `${part}.png`), 'parity') }
  const output = execFileSync('bun', ['scripts/merge-list-v2-evidence.ts', source, destination], { encoding: 'utf8', stdio: 'pipe' })
  expect(JSON.parse(output)).toEqual({ tests: all.length, captures: partCount, matched: partCount })
  const read = (name: string) => JSON.parse(readFileSync(join(destination, name), 'utf8'))
  expect(Object.keys(read('manifest.json').checks).sort()).toEqual([...all].sort())
  expect(read('results.json').stats).toEqual({ expected: all.length, startTime: 'now' })
  expect(read('measure.json')).toEqual({ part: partCount })
  expect(existsSync(join(destination, 'shared-parity/list.png'))).toBe(true)
})
it.each<[string, () => void, string]>([
  ['a missing part', () => rmSync(join(source, 'list-v2-part-2'), { recursive: true }), 'ran 0 times'],
  ['a test that did not run', () => writePart(1, all.slice(1, 3), all.slice(1, 2)), 'part 1: ran 1 of 2 selected tests'],
  ['a test that ran in two parts', () => writePart(2, all.slice(2, 5)), 'ran 2 times'],
  ['a test outside the list', () => writePart(1, [...all.slice(1, 3), `${main} › new`]), 'not in the test list'],
  ['another commit', () => writePart(2, all.slice(3, 5), undefined, { provenance: { run: { commit: 'def' } } }), 'another commit'],
  ['conflicting evidence', () => writePart(2, all.slice(3, 5), undefined, { checks: { [all[1]]: { status: 'failed' } } }), 'differs from an earlier part'],
  ['a changed capture', () => writeFileSync(join(source, 'list-v2-part-3/3.png'), 'changed'), 'SHA-256 mismatch'],
  ['a file written by two parts', () => { for (const part of [1, 2]) writeFileSync(join(source, `list-v2-part-${part}/same.png`), String(part)) }, 'part 2:'],
  ['missing extras', () => rmSync(join(source, 'list-v2-extras'), { recursive: true }), 'extras:'],
])('rejects %s', (_name, change, message) => {
  change()
  expect(() => mergeListV2Evidence(source, destination)).toThrow(message)
})
