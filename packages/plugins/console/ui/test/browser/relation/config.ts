import { defineAccess, defineConfig, bindSchemaLock, defineEntity, accessEntities, accessSystemActions } from '../../../../../../core/src/schema'
import { schemaLock } from '../../../../../../core/src/migrations/schema-lock'
import { identity } from '@workbasehq/plugins/identity'
import { localAuth } from '@workbasehq/plugins/local-auth'
import { legacyPermissions } from '@workbasehq/plugins/permissions'
import { createOrganizations } from '@workbasehq/plugins/organizations'
import { members } from '@workbasehq/plugins/members'
import { mailOutbox } from '@workbasehq/plugins/mail-outbox'

const all = { read: 'allow', create: 'allow', update: 'allow', delete: 'allow' } as const
/** Synthetic instance with two related entities; staff cannot read restricted companies. */
export function relationFixture() {
  const config = defineConfig({ id: 'relation_fields', roles: ['admin', 'staff', 'guest'], organizationOwnerRole: 'admin', languages: ['en'],
    plugins: [identity, localAuth, legacyPermissions, members, createOrganizations(), mailOutbox()], interactive: false,
    entities: {
      company: defineEntity({ fields: { name: { type: 'text', required: true }, restricted: { type: 'bool', default: false } },
        access: { admin: all, staff: { read: { where: { restricted: { eq: false } } }, create: 'deny', update: 'deny', delete: 'deny' }, guest: { read: 'allow', create: 'deny', update: 'deny', delete: 'deny' } } }),
      booking: defineEntity({ fields: { title: { type: 'text', required: true }, starts: { type: 'datetime' }, seats: { type: 'int' }, price: { type: 'float' }, paid: { type: 'bool' }, notes: { type: 'text' } }, access: { admin: all, staff: all, guest: 'deny' } }),
      deadline: defineEntity({ fields: { title: { type: 'text', required: true }, due: { type: 'datetime', required: true } }, access: { admin: all, staff: all, guest: 'deny' } }),
      contact: defineEntity({ fields: { name: { type: 'text', required: true }, company: { type: 'ref', entity: 'company' },
        position: { type: 'text' }, email: { type: 'text' }, former_company: { type: 'ref', entity: 'company' } }, access: { admin: all, staff: all, guest: 'deny' } }),
    },
    access: defineAccess({ predicates: {},
      roles: Object.fromEntries(['admin', 'staff', 'guest'].map(role => [role, { system: Object.fromEntries(accessSystemActions.map(action => [action, role === 'admin' || action === 'invitations.accept' ? 'allow' : 'deny'])) }])),
      entities: Object.fromEntries(accessEntities.map(entity => [entity, { admin: all, staff: 'deny', guest: 'deny' }])),
    }),
  })
  return bindSchemaLock(config, schemaLock(config))
}
