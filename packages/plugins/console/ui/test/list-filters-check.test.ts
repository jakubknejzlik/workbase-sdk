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

/** The committed Instance with one entity of every filterable type and a list page that declares `options`. */
function setup(options: string) {
  const f = instanceFixture(); roots.push(f.root)
  const edit = (file: string, transform: (s: string) => string) => f.put(file, transform(readFileSync(join(f.root, file), 'utf8')))
  f.put('schema/task.ts', `import { defineEntity } from '@workbasehq/core/schema'\nexport default defineEntity({ displayField: 'title', fields: { title: { type: 'string' }, notes: { type: 'text' }, status: { type: 'enum', values: ['open', 'done'] }, owner: { type: 'ref', entity: 'worker' }, parent: { type: 'ref', entity: 'task' }, done: { type: 'bool' }, due: { type: 'datetime' }, estimate: { type: 'int' } } })`)
  f.put('config.ts', `import { defineConfig } from '@workbasehq/core/schema'\nimport worker from './schema/worker'\nimport task from './schema/task'\nexport default defineConfig({ id: 'dictionary_fixture', roles: ['admin'], organizationOwnerRole: 'admin', languages: ['cs', 'en'], entities: { worker, task } })`)
  f.put('ui/tasks/index.ts', `import { entityListPage } from '@workbasehq/plugins/console/ui'\nexport default entityListPage('task', { title: 'tasks.list.title', layout: ['status', 'owner'], ${options} })`)
  for (const lang of ['cs', 'en']) {
    edit(`locales/${lang}/ui.json`, text => JSON.stringify({ ...JSON.parse(text), 'tasks.list.title': 'Tasks', 'tasks.views.mine': 'Mine' }))
    const forms = new Intl.PluralRules(lang).resolvedOptions().pluralCategories.map(category => ['entity.task_' + category, 'Tasks'])
    const fields = ['title', 'notes', 'status', 'owner', 'parent', 'done', 'due', 'estimate', 'status.open', 'status.done']
    edit(`locales/${lang}/domain.json`, text => JSON.stringify({ ...JSON.parse(text), ...Object.fromEntries(forms), ...Object.fromEntries(fields.map(field => [field.includes('.') ? 'enum.task.' + field : 'field.task.' + field, 'Label'])) }))
  }
  return { ...f, edit }
}
const filters = "filters: ['status', 'owner', 'parent', 'done', 'due', 'estimate']"
const view = (where: string, rest = '') => `views: [{ id: 'mine', title: 'tasks.views.mine', where: ${where}${rest} }]`

test('configured filters and views pass check:ui and reach the manifest', async () => {
  const f = setup(`${filters}, ${view("{ owner: { me: true }, status: { in: ['open'] }, due: { period: 'this_month' }, done: { eq: false }, estimate: { gte: 1, lte: 5 } }", ", sort: { key: 'due', direction: 'desc' }, default: true")}`)
  // `me` needs a target with an account link: the committed worker has one.
  expect(await validateInstance(f.root)).toEqual([])
  expect(cli(f.root).status).toBe(0)
  const route = (await extractManifest(f.root)).routes.find(route => route.path === '/tasks')!
  expect(route.filters).toEqual(['status', 'owner', 'parent', 'done', 'due', 'estimate'])
  expect(route.views).toMatchObject([{ id: 'mine', default: true, sort: { key: 'due', direction: 'desc' } }])
}, 30000)

test.each([
  ['unknown filter field', "filters: ['missing']", 'Unknown filter field task.missing'],
  ['text filter field', "filters: ['notes']", 'Unsupported filter field type task.notes: text'],
  ['string filter field', "filters: ['title']", 'Unsupported filter field type task.title: string'],
  ['repeated filter field', "filters: ['done', 'done']", 'Duplicate filter field'],
  ['view on an unknown field', view("{ missing: { eq: 1 } }"), 'Unknown filter field task.missing'],
  ['view on an unsupported field', view("{ title: { eq: 'a' } }"), 'Invalid view filter mine.title'],
  ['unknown enum value', view("{ status: { in: ['closed'] } }"), 'Invalid view filter mine.status'],
  ['operator of another type', view("{ done: { gte: 1 } }"), 'Invalid view filter mine.done'],
  ['value of another type', view("{ estimate: { eq: 'one' } }"), 'Invalid view filter mine.estimate'],
  ['fraction for a whole number', view("{ estimate: { gte: 1.5 } }"), 'Invalid view filter mine.estimate'],
  ['me without a linked record', view("{ parent: { me: true } }"), 'Invalid view filter mine.parent'],
  ['period on a number', view("{ estimate: { period: 'today' } }"), 'Invalid view filter mine.estimate'],
  ['period with an operator', view("{ due: { period: 'today', isNull: false } }"), 'Invalid view filter mine.due'],
  ['unknown sort field', view('{}', ", sort: { key: 'missing', direction: 'asc' }"), 'Unknown filter field task.missing'],
  ['two default views', "views: [{ id: 'a', title: 'tasks.views.mine', default: true }, { id: 'b', title: 'tasks.views.mine', default: true }]", 'Multiple default views'],
  ['repeated view', "views: [{ id: 'a', title: 'tasks.views.mine' }, { id: 'a', title: 'tasks.views.mine' }]", 'Duplicate view id'],
])('check:ui rejects an %s', (_name, options, message) => {
  const result = cli(setup(options).root)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain(message)
}, 30000)

test.each(['cs', 'en'])('check:ui rejects a missing %s view title', lang => {
  const f = setup(view('{}'))
  f.edit(`locales/${lang}/ui.json`, text => { const catalog = JSON.parse(text); delete catalog['tasks.views.mine']; return JSON.stringify(catalog) })
  const result = cli(f.root), output = result.stdout + result.stderr
  expect(result.status).not.toBe(0)
  expect(output).toContain('tasks.views.mine')
  expect(output).toMatch(/ui\/tasks\/index.ts:2:\d+/)
}, 30000)

test('check:ui rejects filters outside a list page', () => {
  const f = setup(filters)
  f.put('ui/tasks/new.ts', `import { page } from '@workbasehq/plugins/console/ui'\nexport default page({ title: 'tasks.list.title', filters: ['done'] })`)
  const result = cli(f.root)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('only allowed on an entity list page')
}, 30000)
