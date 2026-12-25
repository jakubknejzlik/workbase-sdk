import { expect, it } from 'vitest'
import { readQuery, separateRelations, type Capabilities, type Model } from '../src/read'

const refs = Array.from({ length: 7 }, (_, index) => `ref${index}_id`)
const relationNames = Array.from({ length: 7 }, (_, index) => `ref${index}`)
const lookup = (id: number) => ({ fields: { id: { type: 'string' }, name: { type: 'string' } }, columns: ['name'], relations: {}, displayField: 'name', routes: { list: `/l${id}`, detail: `/d${id}` } })
function build(exists: number): Model {
  return { instance: 'synthetic', revision: 1, limits: { root: 100, children: 20, relations: 8, exists },
    entities: { jobs: { fields: { id: { type: 'string' }, title: { type: 'string' }, ...Object.fromEntries(refs.map((field, index) => [field, { type: 'ref', entity: `t${index}` }])) }, columns: ['title', ...refs],
      relations: Object.fromEntries(relationNames.map((name, index) => [name, { entity: `t${index}`, field: refs[index], cardinality: 'n:1' }])), routes: { list: '/jobs', detail: '/jobs/:id' } },
    ...Object.fromEntries(relationNames.map((_, index) => [`t${index}`, lookup(index)])) } as Model['entities'] } as Model
}
const caps: Capabilities = { revision: 1, entities: { jobs: { readable: ['id', 'title', ...refs], writable: [], operations: ['read'] },
  ...Object.fromEntries(relationNames.map((_, index) => [`t${index}`, { readable: ['id', 'name'], writable: [], operations: ['read'], displayField: 'name' }])) } }
const count = (query: ReturnType<typeof readQuery>) => Object.keys(query.include ?? {}).length + (query.labels?.length ?? 0)

it.each([['Staff-like (relations stay inlined)', 100, false], ['Admin-like (relations separate)', 1, true]])('%s detail and edit reads stay within limits.relations', (_, exists, separate) => {
  const model = build(exists)
  expect(separateRelations(model)).toBe(separate)
  const detail = readQuery(model, 'jobs', caps, { id: 'job-a' })
  expect(count(detail)).toBeLessThanOrEqual(model.limits.relations)
  // Every ref still gets its related display value, through include or label.
  for (const [index, field] of refs.entries()) expect(detail.labels?.includes(field) || !!detail.include?.[relationNames[index]]).toBe(true)
  const edit = readQuery(model, 'jobs', caps, { id: 'job-a', purpose: 'edit' })
  expect(count(edit)).toBeLessThanOrEqual(model.limits.relations)
})
it('keeps includes when the combined count fits', () => {
  const model = build(100); model.limits.relations = 14
  const query = readQuery(model, 'jobs', caps, { id: 'job-a' })
  expect(Object.keys(query.include!)).toHaveLength(7); expect(query.labels).toHaveLength(7)
})
it('caps labels for a detail with more refs than limits.relations; extra refs stay loadable separately', () => {
  const model = build(1); model.limits.relations = 5
  const query = readQuery(model, 'jobs', caps, { id: 'job-a' })
  expect(count(query)).toBeLessThanOrEqual(5)
  expect(query.select).toEqual(expect.arrayContaining(refs))
})
