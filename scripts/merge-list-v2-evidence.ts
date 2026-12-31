import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkListV2Evidence } from './check-list-v2-evidence'
import { partCount } from './list-v2-parts'

type Suite = { title: string; file: string; specs?: { title: string; tests: { results: unknown[] }[] }[]; suites?: Suite[] }
type Results = { suites: Suite[]; errors: unknown[]; stats: Record<string, number | string> }
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
/** Files that every part writes under the same name. Playwright output stays in the part's own directory. */
const perPart = new Set(['manifest.json', 'results.json', 'measure.json', 'part.json', 'part-tests.txt', 'playwright-report', 'test-results'])

/** Copy into a tree that other parts also fill. Bun's recursive cpSync rejects an existing directory, so only files are compared. */
function addFiles(source: string, destination: string) {
  if (!statSync(source).isDirectory()) return cpSync(source, destination, { force: false, errorOnExist: true })
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source)) addFiles(join(source, entry), join(destination, entry))
}

/** Titles of the tests that really ran: a listed test without a result does not count. */
function executed(suites: Suite[], path: string[] = []): string[] {
  return suites.flatMap(suite => {
    const here = path.length ? [...path, suite.title] : [suite.file]
    return [...(suite.specs ?? []).filter(spec => spec.tests.some(test => test.results.length)).map(spec => [...here, spec.title].join(' › ')), ...executed(suite.suites ?? [], here)]
  })
}

/** Merge the evidence of all List v2 parts into the tree one serial run writes, and prove that no test is missing or ran twice. */
export function mergeListV2Evidence(source: string, destination: string) {
  const failures: string[] = [], manifest: Record<string, Record<string, unknown>> = {}, ran: string[] = []
  const merged: Results = { suites: [], errors: [], stats: {} }
  let all: string[] | undefined
  mkdirSync(destination, { recursive: true })
  for (let part = 1; part <= partCount; part++) {
    const directory = join(source, `list-v2-part-${part}`)
    try {
      const info = read(join(directory, 'part.json'))
      if (info.part !== part || info.partCount !== partCount) throw new Error('evidence belongs to another part')
      all ??= info.all
      if (!isDeepStrictEqual(info.all, all)) throw new Error('parts were split from different test lists')
      for (const entry of readdirSync(directory)) {
        if (!perPart.has(entry)) addFiles(join(directory, entry), join(destination, entry))
        else if (entry !== 'manifest.json') cpSync(join(directory, entry), join(destination, `part-${part}`, entry), { recursive: true })
      }
      // The last part writes the final measurements, as in a serial run.
      if (existsSync(join(directory, 'measure.json'))) cpSync(join(directory, 'measure.json'), join(destination, 'measure.json'))
      const { provenance, ...sections } = read(join(directory, 'manifest.json'))
      manifest.provenance ??= provenance
      if (provenance?.run?.commit !== (manifest.provenance as any)?.run?.commit) failures.push(`part ${part}: evidence from another commit`)
      manifest.provenance = { ...manifest.provenance, [`part-${part}`]: provenance?.run }
      for (const [section, values] of Object.entries(sections)) for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
        const target = manifest[section] ??= {}
        if (Object.hasOwn(target, key) && !isDeepStrictEqual(target[key], value)) failures.push(`part ${part}: manifest.${section}.${key} differs from an earlier part`)
        target[key] = value
      }
      const results: Results = read(join(directory, 'results.json')), titles = executed(results.suites)
      if (!isDeepStrictEqual([...titles].sort(), [...info.selected].sort())) failures.push(`part ${part}: ran ${titles.length} of ${info.selected.length} selected tests`)
      ran.push(...titles)
      merged.suites.push(...results.suites); merged.errors.push(...results.errors)
      for (const [name, value] of Object.entries(results.stats)) merged.stats[name] = typeof value === 'number' ? Number(merged.stats[name] ?? 0) + value : merged.stats[name] ?? value
    } catch (error) { failures.push(`part ${part}: ${error instanceof Error ? error.message : String(error)}`) }
  }
  // Overflow hint and shared parity ran in their own job; only shared parity writes files.
  try { addFiles(join(source, 'list-v2-extras'), destination) } catch (error) { failures.push(`extras: ${error instanceof Error ? error.message : String(error)}`) }
  writeFileSync(join(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(destination, 'results.json'), JSON.stringify(merged, null, 2) + '\n')
  const counts = new Map<string, number>()
  for (const title of ran) counts.set(title, (counts.get(title) ?? 0) + 1)
  for (const title of all ?? []) if (counts.get(title) !== 1) failures.push(`${title}: ran ${counts.get(title) ?? 0} times`)
  for (const title of counts.keys()) if (!all?.includes(title)) failures.push(`${title}: not in the test list`)
  let captures
  try { captures = checkListV2Evidence(destination) } catch (error) { failures.push(error instanceof Error ? error.message : String(error)) }
  if (failures.length) throw new Error(`List v2 evidence of ${partCount} parts is incomplete:\n${failures.slice(0, 50).join('\n')}`)
  return { tests: ran.length, ...captures! }
}
if (import.meta.main) {
  if (process.argv.length !== 4) throw new Error('Usage: bun scripts/merge-list-v2-evidence.ts <downloaded-parts-directory> <merged-directory>')
  console.log(JSON.stringify(mergeListV2Evidence(process.argv[2], process.argv[3])))
}
