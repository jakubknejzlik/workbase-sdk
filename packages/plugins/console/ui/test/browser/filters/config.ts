import { defineInstance } from '../../../../../../core/src/config'
import { identity } from '@workbasehq/plugins/identity'
import { localAuth } from '@workbasehq/plugins/local-auth'
import { legacyPermissions } from '@workbasehq/plugins/permissions'
import { createOrganizations } from '@workbasehq/plugins/organizations'
import { members } from '@workbasehq/plugins/members'
import { mailOutbox } from '@workbasehq/plugins/mail-outbox'

const roles = ['admin', 'staff', 'limited']
const entities = ['users', 'person', 'project', 'task']
const all = ['read', 'create', 'update', 'delete'] as const
/** Synthetic tasks of linked people. Staff read only their own account; the limited role reads neither accounts nor projects. */
export function filtersFixture() {
  return defineInstance({ id: 'list_filters', revision: 1, roles, organizationOwnerRole: 'admin', account: { entity: 'users' }, interactive: false,
    plugins: [identity, localAuth, legacyPermissions, members, createOrganizations(), mailOutbox()],
    entities: {
      users: { fields: { name: { type: 'string' } } },
      person: { displayField: 'name', fields: { name: { type: 'string', required: true }, user: { type: 'ref', entity: 'users', userLink: true } }, relations: { account: { field: 'user', entity: 'users' } } },
      project: { displayField: 'name', fields: { name: { type: 'string', required: true } } },
      task: { displayField: 'title', fields: { title: { type: 'string', required: true }, status: { type: 'enum', values: ['open', 'waiting', 'done'] },
        owner: { type: 'ref', entity: 'person' }, project: { type: 'ref', entity: 'project' }, done: { type: 'bool' }, due: { type: 'datetime' }, estimate: { type: 'int' } } },
    },
    permissions: Object.fromEntries(roles.map(role => [role, Object.fromEntries(entities.filter(entity => role !== 'limited' || entity === 'task' || entity === 'person').map(entity => [entity, [...all]]))])),
    policies: Object.fromEntries(entities.map(entity => [entity, { admin: 'all', staff: entity === 'users' ? { where: { id: { eq: '$actor.id' } } } : 'all', limited: entity === 'task' || entity === 'person' ? 'all' : 'none' }])),
  })
}
