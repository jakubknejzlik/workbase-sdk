// Collect `perf {...}` / `perf-regression-tripped {...}` lines from `WORKBASE_PERF_REPORT=1 bun run test:perf`
// output (stdin) into a JSON artifact: bun scripts/perf-report.ts <out.json> < perf.log
import { readFileSync, writeFileSync } from 'node:fs'
const text = readFileSync(0, 'utf8')
const parse = (prefix: string) => text.split('\n').flatMap((l: string) => { const i = l.indexOf(`${prefix} {`); return i < 0 ? [] : [JSON.parse(l.slice(i + prefix.length + 1))] })
const operations = parse('perf'); const regressions = parse('perf-regression-tripped')
if (!operations.length || !regressions.length) { console.error('perf report is empty: no operation or regression lines found'); process.exit(1) }
writeFileSync(process.argv[2] ?? 'perf-report.json', JSON.stringify({ operations, regressions }, null, 2) + '\n')
console.log(`wrote ${operations.length} operations, ${regressions.length} tripped regressions`)
