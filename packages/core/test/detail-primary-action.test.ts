import { expect, it } from 'vitest'
import { z } from 'zod'
import { defineInstance } from '../src/config'
import { defineCommand } from '../src/commands'
import { detailDisplaySchema } from '../src/detail-display'
import { KernelRegistry } from '../src/kernel/registry'
import { consoleUI } from '@workbasehq/plugins/console'
import { consoleModel } from '../src/console-model'
import { scopeOperations } from '../src/scope-operations'
import type { Scope } from '../src/types'
import { legacyPermissions } from '@workbasehq/plugins/permissions'

const command = (name = 'entries/check', input: z.ZodType = z.object({ entry: z.string().meta({ referenceEntity: 'entries' }) })) => defineCommand({ name, input,
  permission: { entity: 'entries', operation: 'update' }, plan: () => ({ rules: [], result: { status: 200, body: {} }, event: { entity: 'entries', entityId: 'one', operation: 'test' } }) })
const config = () => defineInstance({ id: 'c8', revision: 1, interactive: false, roles: ['owner', 'viewer'], plugins: [legacyPermissions, consoleUI()],
  entities: { entries: { fields: { name: { type: 'string' } } }, workers: { fields: { name: { type: 'string' } } } },
  permissions: { owner: { entries: ['read', 'update'], workers: ['read', 'delete'] }, viewer: { entries: ['read'], workers: ['read'] } },
  policies: { entries: { owner: 'all', viewer: 'all' }, workers: { owner: 'all', viewer: 'all' } },
  commands: ['entries/check', 'entries/other'], ui: { entities: { entries: { detail: { primaryAction: { command: 'entries/check' } } } } },
})
const compile = (commands = [command(), command('entries/other')], source = config()) => new KernelRegistry(source, { commands: new Map(commands.map(c => [c.name, c])) })
it('C8 strict schema accepts only the explicit minimal primary reference', () => {
  expect(detailDisplaySchema.parse({ primaryAction: { command: 'entries/check' } })).toEqual({ primaryAction: { command: 'entries/check' } })
  for (const primaryAction of [{}, { command: '' }, { command: 'entries/check', fallback: true }, 'entries/check']) expect(() => detailDisplaySchema.parse({ primaryAction })).toThrow()
})
it('C8 config validates an existing nondestructive row command before mount', () => { expect(compile().commands.has('entries/check')).toBe(true) })
it('C8 config rejects an unknown primary command', () => { expect(() => compile([])).toThrow('Unknown UI detail primary action command: entries.entries/check') })
it.each(['permission', 'additionalPermissions', 'replacesCrud'] as const)('C8 rejects delete declared in %s, including workers/delete additional grant', kind => {
  const c = command()
  if (kind === 'permission') c.permission = { entity: 'entries', operation: 'delete' }
  if (kind === 'additionalPermissions') c.additionalPermissions = [{ entity: 'workers', operation: 'read' }, { entity: 'workers', operation: 'delete' }]
  if (kind === 'replacesCrud') c.ui = { replacesCrud: 'delete' }
  expect(() => compile([c])).toThrow('Ineligible UI detail primary action: entries.entries/check')
})
it.each([z.object({ note: z.string() }), z.object({ entries: z.array(z.string().meta({ referenceEntity: 'entries' })) }), z.object({ one: z.string().meta({ referenceEntity: 'entries' }), two: z.string().meta({ referenceEntity: 'entries' }) })])('C8 rejects non-row or ambiguous command schema %#', input => {
  expect(() => compile([command('entries/check', input)])).toThrow('requires an existing row command with exactly one scalar reference')
})
it('C8 validates console contribution detail with the same authoritative registry', () => {
  const source = config(); delete source.ui
  source.plugins = [...source.plugins!, { name: 'c8-contribution', version: '1', requires: { console: '^1' as const }, contributes: { console: { entities: { entries: { detail: { primaryAction: { command: 'entries/check' } } } } } } }]
  const c = command(); c.additionalPermissions = [{ entity: 'workers', operation: 'delete' }]
  expect(() => compile([c], source)).toThrow('Ineligible UI detail primary action')
})
it('C8 projection removes denied or live-revoked primary and never substitutes another authorized command', () => {
  let denied = false
  const source = config()
  source.plugins = [...source.plugins!, { name: 'c8-guard', version: '1', commandGuard: c => denied && c.name === 'entries/check' ? { allow: false, code: 'permission_denied' } : { allow: true } }]
  const kernel = compile(undefined, source)
  const read = (role = 'owner') => { const scope: Scope = { organizationId: 'org', actor: { type: 'user', id: 'one' }, role, correlationId: 'c8' }; scopeOperations.set(scope, { operations: null }); return consoleModel(kernel, scope) }
  const expected = { command: 'entries/check' }
  for (const detail of [read().model.entities.entries.detail, read().model.ui?.entities?.entries.detail, read().console?.entities.entries.detail]) expect(detail?.primaryAction).toEqual(expected)
  denied = true
  const revoked = read()
  expect(revoked.capabilities.commands).toContain('entries/other')
  for (const detail of [revoked.model.entities.entries.detail, revoked.model.ui?.entities?.entries.detail, revoked.console?.entities.entries.detail, read('viewer').model.entities.entries.detail]) expect(detail).not.toHaveProperty('primaryAction')
})
