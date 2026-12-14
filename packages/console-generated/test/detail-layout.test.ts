import { describe, expect, it } from 'vitest'
import { planDetailLayout } from '../src/detail-layout-plan'
import { detailSectionsSchema, validateDetailLayout } from '../../core/src/detail-layout'

const many = { a: { many: true }, b: { many: true }, c: { many: true }, d: { many: true } }
const parse = (value: unknown) => detailSectionsSchema.safeParse(value).success
const valid = { stacks: [['info', 'a'], ['b']], weights: [1.45, 1] }

describe('two-stack schema', () => {
  it('accepts the variant and rejects mixed/malformed forms', () => {
    expect(parse([valid])).toBe(true)
    expect(parse([{ ...valid, stackedOrder: ['info', 'b', 'a'] }])).toBe(true)
    expect(parse([{ ...valid, row: ['a'] }])).toBe(false)
    expect(parse([{ fields: 'info', weights: [1, 1] }])).toBe(false)
    expect(parse([{ row: ['a'], stackedOrder: ['a'] }])).toBe(false)
    expect(parse([{ stacks: [['a']], weights: [1, 1] }])).toBe(false)
    expect(parse([{ stacks: [['a'], []], weights: [1, 1] }])).toBe(false)
    expect(parse([{ stacks: [['a'], ['b'], ['c']], weights: [1, 1] }])).toBe(false)
    expect(parse([{ stacks: [['a'], ['']], weights: [1, 1] }])).toBe(false)
    expect(parse([{ stacks: [['a'], ['b']] }])).toBe(false)
    for (const weights of [[0.4, 1], [1, 2.1], [Infinity, 1], [NaN, 1]]) expect(parse([{ stacks: [['a'], ['b']], weights }])).toBe(false)
    expect(parse([{ stacks: [['a'], ['b']], weights: [0.5, 2] }])).toBe(true)
  })
  it('validates keys, duplicates and stackedOrder', () => {
    const check = (sections: any[]) => () => validateDetailLayout('e', many, sections)
    expect(check([valid])).not.toThrow()
    expect(check([{ stacks: [['a'], ['zzz']], weights: [1, 1] }])).toThrow(/Unknown/)
    expect(check([{ stacks: [['a', 'a'], ['b']], weights: [1, 1] }])).toThrow(/Duplicate/)
    expect(check([{ stacks: [['a'], ['a']], weights: [1, 1] }])).toThrow(/Duplicate/)
    expect(check([{ fields: 'info' }, valid])).toThrow(/Duplicate/)
    expect(check([{ row: ['a'] }, { stacks: [['a'], ['b']], weights: [1, 1] }])).toThrow(/Duplicate/)
    expect(check([{ ...valid, stackedOrder: ['b', 'info', 'a'] }])).not.toThrow()
    expect(check([{ ...valid, stackedOrder: ['info', 'b', 'a'] }])).not.toThrow()
    expect(check([{ ...valid, stackedOrder: ['a', 'info', 'b'] }])).toThrow(/preserve/)
    expect(check([{ ...valid, stackedOrder: ['info', 'a'] }])).toThrow(/stackedOrder/)
    expect(check([{ ...valid, stackedOrder: ['info', 'a', 'b', 'b'] }])).toThrow(/stackedOrder/)
    expect(check([{ ...valid, stackedOrder: ['info', 'a', 'c'] }])).toThrow(/stackedOrder/)
  })
})

describe('planDetailLayout', () => {
  const sections: any[] = [{ stacks: [['info', 'a'], ['b', 'c']], weights: [1.45, 1], stackedOrder: ['b', 'c', 'info', 'a'] }]
  it('consumes cards once, keeps order and appends unspecified', () => {
    expect(planDetailLayout(sections, ['info', 'a', 'b', 'c', 'd'])).toEqual([
      { kind: 'stacks', stacks: [{ keys: ['info', 'a'], weight: 1.45 }, { keys: ['b', 'c'], weight: 1 }], order: ['b', 'c', 'info', 'a'] },
      { kind: 'row', keys: ['d'] }])
  })
  it('defaults to stack-major order', () => {
    expect(planDetailLayout([{ ...sections[0], stackedOrder: undefined }], ['info', 'a', 'b', 'c'])[0]).toMatchObject({ order: ['info', 'a', 'b', 'c'] })
  })
  it('prunes missing cards, keeping weights with their stack', () => {
    expect(planDetailLayout(sections, ['b', 'a', 'c'])).toEqual([{ kind: 'stacks', stacks: [{ keys: ['a'], weight: 1.45 }, { keys: ['b', 'c'], weight: 1 }], order: ['b', 'c', 'a'] }])
    expect(planDetailLayout(sections, ['a', 'info', 'd'])).toEqual([
      { kind: 'stacks', stacks: [{ keys: ['info', 'a'], weight: 1.45 }], order: ['info', 'a'] }, { kind: 'row', keys: ['d'] }])
    expect(planDetailLayout(sections, ['d', 'e'])).toEqual([{ kind: 'row', keys: ['d'] }, { kind: 'row', keys: ['e'] }])
  })
  it('leaves row/info sections unchanged', () => {
    expect(planDetailLayout([{ fields: 'info' }, { row: ['a', 'b'] }], ['b', 'a', 'info', 'c'])).toEqual([
      { kind: 'row', keys: ['info'] }, { kind: 'row', keys: ['a', 'b'] }, { kind: 'row', keys: ['c'] }])
  })
})

describe('planDetailLayout retains cards regardless of content', () => {
  it('keeps authorized cards (empty collections included) once, in declared then original order', () => {
    const keys = ['info', 'a', 'b', 'empty', 'z']
    const plan = planDetailLayout([{ stacks: [['info', 'empty'], ['b']], weights: [1, 1] }], keys)
    const flat = plan.flatMap(item => item.kind === 'stacks' ? item.order : item.keys)
    expect(flat).toEqual(['info', 'empty', 'b', 'a', 'z'])
    expect(new Set(flat).size).toBe(keys.length)
  })
  it('drops a stack whose cards are all unavailable and keeps the other weight', () => {
    expect(planDetailLayout([{ stacks: [['a'], ['b']], weights: [0.5, 2] }], ['b'])).toEqual([
      { kind: 'stacks', stacks: [{ keys: ['b'], weight: 2 }], order: ['b'] }])
  })
})
