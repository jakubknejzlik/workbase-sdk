import { expect, it } from 'vitest'
import { assignShards } from './shard-sequencer'

const files = ['initial-composition-workflow', 'submit-change', 'sdk-upgrade', 'local-target', ...Array.from({ length: 40 }, (_, index) => `other-${index}`)].map(name => `/repo/packages/mcp/test/${name}.test.ts`)
it.each([1, 2, 5, 60])('puts every file into exactly one of %i shards', count => {
  const shards = assignShards(files, count)
  expect(shards).toHaveLength(count)
  expect(shards.flat().sort()).toEqual([...files].sort())
})
it('does not depend on the input order and separates the slowest files', () => {
  const shards = assignShards(files, 4)
  expect(assignShards([...files].reverse(), 4)).toEqual(shards)
  expect(new Set(files.slice(0, 4).map(file => shards.findIndex(shard => shard.includes(file)))).size).toBe(4)
})
