import { expect, it } from 'vitest'
import { formSectionsSchema } from '../../core/src/form-display'
import { writeSchema } from '../src/write'
import type { Model, Capabilities } from '../src/read'

it.each([undefined, false, true])('C7 strict section schema accepts optional boolean %s', collapsed => {
  const section = { id: 'details', label: 'Details', fields: ['note'], ...(collapsed === undefined ? {} : { collapsed }) }
  expect(formSectionsSchema.parse([section])).toEqual([section])
})
it.each(['true', 1, null, {}, []])('C7 strict section schema rejects nonboolean %j', collapsed => {
  expect(formSectionsSchema.safeParse([{ id: 'details', label: 'Details', fields: ['note'], collapsed }]).success).toBe(false)
})
it('C7 section schema still rejects unknown keys', () => {
  expect(formSectionsSchema.safeParse([{ id: 'details', label: 'Details', fields: [], collapse: true }]).success).toBe(false)
})
it.each([undefined, false, true])('C7 write schemas carry declared collapsed %s after authorization', collapsed => {
  const model = { instance: 'c7', entities: { records: { columns: ['note', 'secret'], fields: { note: { type: 'string' }, secret: { type: 'string' } }, relations: {},
    writeSchema: { properties: { note: { type: 'string' }, secret: { type: 'string' } } },
    sections: [{ id: 'details', label: 'Details', fields: ['note', 'secret'], ...(collapsed === undefined ? {} : { collapsed }) }],
  } } } as unknown as Model
  const caps = { entities: { records: { operations: ['read', 'create', 'update'], readable: ['note'], writable: ['note'] } } } as unknown as Capabilities
  for (const view of ['create', 'edit'] as const) {
    const result = writeSchema(model, 'records', caps, view)
    expect(Object.keys(result.properties)).toEqual(['note'])
    expect(result.properties.note['x-ui']).toMatchObject({ section: 'section:details', ...(collapsed === undefined ? {} : { collapsed }) })
    expect(Object.hasOwn(result.properties.note['x-ui'], 'collapsed')).toBe(collapsed !== undefined)
  }
})
