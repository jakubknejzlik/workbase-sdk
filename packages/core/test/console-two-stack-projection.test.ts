import { expect, it } from 'vitest'
import { consolePresentation } from '../src/console-presentation'
import type { ConsoleAuthorization } from '../src/console-authorization'
import type { ConsoleEntityDisplay } from '../src/console-contract'
import type { KernelRegistry } from '../src/kernel/registry'
import type { Scope } from '../src/types'

// Authority stub applying the same rules as consoleAuthorization for relations and
// context lists, so each denied input can be exercised on its own.
const relations: Record<string, { entity: string; field: string; many?: boolean; through?: { entity: string; field: string } }> = {
  children: { entity: 'specimens', field: 'parent_id', many: true },
  tags: { entity: 'tags', field: 'specimen_id', many: true, through: { entity: 'tag_links', field: 'tag_id' } },
}
function project(denied: string[], detail: NonNullable<ConsoleEntityDisplay['detail']>, allowedCommands = true) {
  const read = (entity: string, field: string) => !denied.includes(`${entity}.${field}`)
  const authority = {
    read, literals: read, canRead: (entity: string) => read(entity, 'id'),
    write: () => false, operation: () => false, command: () => allowedCommands,
    relation: (entity: string, key: string) => {
      const r = relations[key]
      return r && read(entity, 'id') && read(r.entity, 'id') && read(r.many ? r.entity : entity, r.field)
        && (!r.through || read(r.entity, r.through.field) && read(r.through.entity, 'id')) ? r : undefined
    },
  } as unknown as ConsoleAuthorization
  const kernel = { config: { entities: { specimens: { fields: {} } } } } as unknown as KernelRegistry
  return consolePresentation(kernel, { role: 'owner' } as Scope, authority).display('specimens', { detail }).detail!
}
const base = {
  fields: ['name', 'note'],
  summary: ['name', { field: 'note', when: { field: 'state', eq: 'done' } }],
  lists: { notes: { entity: 'specimens', label: 'Notes', bind: { field: 'parent_id', record: 'id' as const }, columns: ['name'] } },
  relations: { children: { columns: ['name'] }, tags: { columns: ['name'] } },
  sections: [{ stacks: [['info', 'children', 'tags'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'tags', 'children'] }],
} as NonNullable<ConsoleEntityDisplay['detail']>
const all = { stacks: [['info', 'children', 'tags'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'tags', 'children'] }

it.each([
  { name: 'nothing denied', denied: [], expected: all },
  { name: 'denied information field keeps the info card', denied: ['specimens.name'], expected: all, fields: ['note'], summary: [{ field: 'note', when: { field: 'state', eq: 'done' } }] },
  { name: 'denied conditional operand drops only that item, keeps the info card', denied: ['specimens.state'], expected: all, fields: ['name', 'note'], summary: ['name'] },
  { name: 'denied relation target id', denied: ['tags.id'], expected: { stacks: [['info', 'children'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'children'] } },
  { name: 'denied relation bind field', denied: ['tags.specimen_id'], expected: { stacks: [['info', 'children'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'children'] } },
  { name: 'denied relation through field only', denied: ['tags.tag_id'], expected: { stacks: [['info', 'children'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'children'] } },
  { name: 'denied join entity id only', denied: ['tag_links.id'], expected: { stacks: [['info', 'children'], ['notes']], weights: [1.45, 0.8], stackedOrder: ['notes', 'info', 'children'] } },
  { name: 'denied list bind field drops the second stack and keeps the first weight', denied: ['specimens.parent_id'], expected: { stacks: [['info', 'tags']], weights: [1.45], stackedOrder: ['info', 'tags'] }, noChildren: true },
  { name: 'denied application access (record id) leaves only the info card', denied: ['specimens.id'], expected: { stacks: [['info']], weights: [1.45], stackedOrder: ['info'] }, noChildren: true },
])('two stacks: $name', ({ denied, expected, fields, summary, noChildren }) => {
  const result = project(denied, base)
  expect(result.sections).toEqual([expected])
  if (fields) expect(result.fields).toEqual(fields)
  if (summary) expect(result.summary).toEqual(summary)
  // Every surviving authored card appears exactly once.
  const cards = result.sections![0].stacks!.flat()
  expect(new Set(cards).size).toBe(cards.length)
  expect([...(result.sections![0].stackedOrder ?? [])].sort()).toEqual([...cards].sort())
  if (noChildren) expect(cards).not.toContain('children')
  expect(Object.keys(result.lists!)).toEqual(expected.stacks.flat().includes('notes') ? ['notes'] : [])
})

it('two stacks: empty-but-authorized card sets keep a single stack and the second weight', () => {
  const detail = { ...base, sections: [{ stacks: [['tags'], ['info', 'notes']], weights: [0.5, 2] }] } as typeof base
  expect(project(['tags.id'], detail).sections).toEqual([{ stacks: [['info', 'notes']], weights: [2] }])
  expect(project([], detail).sections).toEqual([{ stacks: [['tags'], ['info', 'notes']], weights: [0.5, 2] }])
})

it('two stacks: all cards denied removes the section while info remains available', () => {
  const detail = { ...base, sections: [{ stacks: [['tags'], ['notes']], weights: [1, 1] }] } as typeof base
  expect(project(['tags.id', 'specimens.parent_id'], detail).sections).toEqual([])
})
