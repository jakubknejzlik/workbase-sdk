import { expect, it } from 'vitest'
import { commandDefinitions, detailPrimaryAction } from '../src/write'
import type { Capabilities, Command, Model } from '../src/read'
const command = (name: string): Command => ({ name, permission: { entity: 'entries', operation: 'update' }, inputSchema: { type: 'object', properties: { entry: { type: 'string', referenceEntity: 'entries' } } } })
it('C8 resolves the explicit name independent of order; denied, absent and destructive references have no fallback', () => {
  const selected = command('entries/selected'), other = command('entries/other')
  const model = { entities: { entries: { detail: { primaryAction: { command: selected.name } } } }, commands: [other, selected] } as unknown as Model
  const caps: Capabilities = { revision: 1, commands: [other.name, selected.name], entities: { entries: { operations: ['read'], readable: ['id'], writable: [] } } }
  expect(detailPrimaryAction(model, 'entries', caps)).toBe(selected)
  model.commands!.reverse(); expect(detailPrimaryAction(model, 'entries', caps)).toBe(selected)
  caps.commands = [other.name]; expect(detailPrimaryAction(model, 'entries', caps)).toBeUndefined()
  caps.commands.push(selected.name); selected.additionalPermissions = [{ entity: 'workers', operation: 'delete' }]
  expect(detailPrimaryAction(model, 'entries', caps)).toBeUndefined()
  delete model.entities.entries.detail!.primaryAction; expect(detailPrimaryAction(model, 'entries', caps)).toBeUndefined()
})

it('C8 promotes an authorized update replacement despite CRUD update; keeps ordinary replacement suppression and denies missing grants/delete', () => {
  const selected: Command = { ...command('entries/selected'), ui: { replacesCrud: 'update' } }
  const other = { ...command('entries/other'), ui: { replacesCrud: 'update' } }
  const model = { entities: { entries: { detail: { primaryAction: { command: selected.name } } } }, commands: [other, selected] } as unknown as Model
  const caps: Capabilities = { revision: 1, commands: [other.name, selected.name], entities: { entries: { operations: ['read', 'update'], readable: ['id', 'version'], writable: [] } } }
  expect(detailPrimaryAction(model, 'entries', caps)).toBe(selected)
  expect(commandDefinitions(model, 'entries', caps)).toEqual([])
  caps.commands = [other.name]; expect(detailPrimaryAction(model, 'entries', caps)).toBeUndefined()
  caps.commands.push(selected.name); selected.additionalPermissions = [{ entity: 'workers', operation: 'delete' }]
  expect(detailPrimaryAction(model, 'entries', caps)).toBeUndefined()
})
