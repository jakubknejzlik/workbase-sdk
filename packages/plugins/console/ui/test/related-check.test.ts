import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, test } from 'vitest'
import { validateInstance } from '../src/check'
import { extractManifest } from '../src/vite'
import { instanceFixture } from './fixture'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })))
const command = JSON.parse(readFileSync('package.json', 'utf8')).scripts['check:ui']
const cli = (root: string) => spawnSync('sh', ['-c', command + ' "$1"', 'check-ui', root], { encoding: 'utf8' })
const good = "related('note', 'worker', ['body'], 'workers.detail.notes')"

/** The committed Instance plus a second entity that refers to workers. */
function setup(node: string) {
  const f = instanceFixture(); roots.push(f.root)
  const edit = (file: string, transform: (s: string) => string) => f.put(file, transform(readFileSync(join(f.root, file), 'utf8')))
  f.put('schema/note.ts', `import { defineEntity } from '@workbasehq/core/schema'\nexport default defineEntity({ displayField: 'body', fields: { body: { type: 'string' }, other: { type: 'string' }, worker: { type: 'ref', entity: 'worker' }, parent: { type: 'ref', entity: 'note' } } })`)
  f.put('config.ts', `import { defineConfig } from '@workbasehq/core/schema'\nimport worker from './schema/worker'\nimport note from './schema/note'\nexport default defineConfig({ id: 'dictionary_fixture', roles: ['admin'], organizationOwnerRole: 'admin', languages: ['cs', 'en'], entities: { worker, note } })`)
  f.put('ui/workers/-detail.layout.ts', `import { related, slot, type Node } from '@workbasehq/plugins/console/ui'\nexport default ['name', 'status', 'locked', slot('fieldValue', { value: 'user' }), ${node}] satisfies Node[]`)
  for (const lang of ['cs', 'en']) {
    edit(`locales/${lang}/ui.json`, text => JSON.stringify({ ...JSON.parse(text), 'workers.detail.notes': 'Notes' }))
    const forms = new Intl.PluralRules(lang).resolvedOptions().pluralCategories.map(category => ['entity.note_' + category, 'Notes'])
    edit(`locales/${lang}/domain.json`, text => JSON.stringify({ ...JSON.parse(text), ...Object.fromEntries(forms), 'field.note.body': 'Body', 'field.note.other': 'Other', 'field.note.worker': 'Worker', 'field.note.parent': 'Parent' }))
  }
  return { ...f, edit }
}

test('a related card passes check:ui and puts its entity into the manifest', async () => {
  const f = setup(good)
  expect(await validateInstance(f.root)).toEqual([])
  expect(cli(f.root).status).toBe(0)
  const manifest = await extractManifest(f.root)
  expect(Object.keys(manifest.entities)).toContain('note')
})

test.each([
  ['unknown entity', "related('missing', 'worker', [], 'workers.detail.notes')", 'Unknown related entity missing'],
  ['unknown field', "related('note', 'missing', [], 'workers.detail.notes')", 'note.missing is not a ref to worker'],
  ['field that is not a ref', "related('note', 'body', [], 'workers.detail.notes')", 'note.body is not a ref to worker'],
  ['ref to another entity', "related('note', 'parent', [], 'workers.detail.notes')", 'note.parent is not a ref to worker'],
  ['unknown column', "related('note', 'worker', ['missing'], 'workers.detail.notes')", 'Unknown related column note.missing'],
  ['repeated column', "related('note', 'worker', ['body', 'body'], 'workers.detail.notes')", 'Duplicate related column'],
])('check:ui rejects an %s', (_name, node, message) => {
  const result = cli(setup(node).root)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(message)
}, 30000)

test('check:ui rejects the card outside a detail page and an untranslated title', async () => {
  const f = setup(good)
  f.edit('locales/cs/ui.json', text => { const copy = JSON.parse(text); delete copy['workers.detail.notes']; return JSON.stringify(copy) })
  expect(await validateInstance(f.root)).toEqual([expect.objectContaining({ code: 'missing-key', lang: 'cs' })])
  f.put('ui/workers/new.ts', `import { entityCreatePage, related } from '@workbasehq/plugins/console/ui'\nexport default entityCreatePage('worker', { title: 'workers.create.title', layout: ['name', 'status', ${good}], omit: ['user'] })`)
  expect(await validateInstance(f.root)).toContainEqual(expect.objectContaining({ code: 'source', message: expect.stringContaining('only allowed on an entity detail page') }))
})
