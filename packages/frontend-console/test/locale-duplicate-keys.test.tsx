import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(__dirname, '../src/locales')

export function findDuplicateKeys(text: string): string[] {
  const seen = new Set<string>()
  const dups = new Set<string>()
  for (const m of text.matchAll(/^\s*("(?:[^"\\]|\\.)*")\s*:/gm)) {
    if (seen.has(m[1])) dups.add(JSON.parse(m[1]))
    seen.add(m[1])
  }
  return [...dups]
}

describe('locale files', () => {
  it('detects duplicates in raw text', () => {
    expect(findDuplicateKeys('{\n  "a": "x",\n  "a": "y"\n}')).toEqual(['a'])
  })

  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    it(`${file} has no duplicate keys`, () => {
      expect(findDuplicateKeys(readFileSync(join(dir, file), 'utf8'))).toEqual([])
    })
  }
})
