import { basename } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

/** Seconds per slow file, from SDK CI run 52868607146. They only balance shards: a stale or missing entry costs time, never coverage. */
const seconds: Record<string, number> = {
  'initial-composition-workflow.test.ts': 522,
  'local-target.test.ts': 467,
  'sdk-upgrade.test.ts': 376,
  'initialization.test.ts': 370,
  'sdk-upgrade-promotion.test.ts': 298,
  'submit-change.test.ts': 270,
  'v3-instance-display-name.test.ts': 250,
  'constraints.test.ts': 209,
  'presentation.test.ts': 206,
  'composition-roles.test.ts': 203,
  'dependency-transaction.test.ts': 194,
  'composition.test.ts': 135,
  'composition-access.test.ts': 127,
  'bootstrap-composition.test.ts': 105,
  'stdio-github-target.test.ts': 93,
  'sdk-upgrade-worker.test.ts': 80,
  'stdio-openapi.test.ts': 75,
  'contract.test.ts': 72,
  'initial-composition-plan.test.ts': 60,
  'restart-recovery.test.ts': 57,
  'composition-functional.test.ts': 51,
  'sdk-upgrade-process.test.ts': 48,
  'v3-languages.test.ts': 44,
}
const defaultSeconds = 10
const cost = (file: string) => seconds[basename(file)] ?? defaultSeconds

/** Vitest shards by path hash, which put 31 of 79 minutes into one of five shards. Assign the slowest file first to the lightest shard. */
export function assignShards(files: string[], count: number): string[][] {
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] as string[] }))
  for (const file of [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const lightest = shards.reduce((best, shard) => shard.total < best.total ? shard : best)
    lightest.total += cost(file); lightest.files.push(file)
  }
  return shards.map(shard => shard.files)
}

export default class WeightedSequencer extends BaseSequencer {
  /** Start the slowest files first, so that no worker is left with one at the end. */
  async sort(specifications: TestSpecification[]) {
    return [...specifications].sort((a, b) => cost(b.moduleId) - cost(a.moduleId))
  }
  async shard(specifications: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!
    const mine = new Set(assignShards([...new Set(specifications.map(specification => specification.moduleId))], count)[index - 1])
    return specifications.filter(specification => mine.has(specification.moduleId))
  }
}
