import { mkdtemp, mkdir, rm, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { runAccessCli } from '../../src/access-lock/cli'
import { accessEntities, accessSystemActions } from '../../src/access'
import { loadConfig } from '../../src/schema/load'
import { schemaLock } from '../../src/migrations/schema-lock'

it('check:access reports a rule that can never match with file and line, without failing the check', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'access-diagnostics-')))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const sdk = JSON.stringify(resolve('packages/core/src/schema.ts'))
    await mkdir(join(root, 'schema'))
    await writeFile(join(root, 'schema/worker.ts'), `import { accountLink, defineEntity } from ${sdk}
export default defineEntity({
  fields: { name: { type: 'text' }, user: accountLink() },
  displayField: 'name',
  access: { staff: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } },
})
`)
    await writeFile(join(root, 'schema/report.ts'), `import { defineEntity } from ${sdk}
export default defineEntity({
  fields: { title: { type: 'text' }, owner: { type: 'ref', entity: 'worker' } },
  relations: { owner_record: { entity: 'worker', field: 'owner' } },
  displayField: 'title',
  access: { staff: {
    read: 'allow',
    create: 'deny',
    update: { where: { use: 'owned' } },
    delete: 'deny',
  } },
})
`)
    const system = Object.fromEntries(accessSystemActions.map(action => [action, 'deny']))
    const entities = Object.fromEntries(accessEntities.map(entity => [entity, { staff: 'deny' }]))
    await writeFile(join(root, 'access.ts'), `import { defineAccess } from ${sdk}
export default defineAccess(${JSON.stringify({ roles: { staff: { system } }, entities, predicates: { owned: { owner_record: { user: { eq: '$actor.id' } } } } })})
`)
    const declaration = `defineConfig({ id: 'ownership', roles: ['staff'], organizationOwnerRole: 'staff', languages: ['en'], entities: { worker, report }, access })`
    const imports = `import access from './access.ts'
import worker from './schema/worker.ts'
import report from './schema/report.ts'
`
    await writeFile(join(root, 'config.ts'), `import { defineConfig } from ${sdk}\n${imports}export default ${declaration}\n`)
    const { config } = await loadConfig(join(root, 'config.ts'))
    await writeFile(join(root, 'schema.lock.json'), JSON.stringify(schemaLock(config)))
    await writeFile(join(root, 'config.ts'), `import { defineConfig, bindSchemaLock } from ${sdk}\n${imports}import lock from './schema.lock.json'\nexport default bindSchemaLock(${declaration}, lock)\n`)

    expect(await runAccessCli(['--config', pathToFileURL(join(root, 'config.ts')).pathname, '--root', root, '--write'])).toBe(0)
    expect(warn.mock.calls).toEqual([['schema/report.ts:9:5: warning: Access rule can never match: update on report for role staff goes through related entity worker, which does not allow update for role staff. A relation is checked with the same operation.']])
  } finally {
    warn.mockRestore()
    log.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
