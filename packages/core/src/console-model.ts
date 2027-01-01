import { z } from 'zod'
import { bodyValidator } from './config'
import { capabilities } from './capabilities'
import { scopeMiddleware } from './authorization'
import { fieldsFor, fieldType, operatorsFor } from './query/schema'
import { labelDependencies } from './query/labels'
import { QUERY_LIMITS } from './query/limits'
import { consolePresentation } from './console-presentation'
import { consoleAuthorization } from './console-authorization'
import { consoleInputSchema } from './console-input-schema'
import type { KernelRegistry } from './kernel/registry'
import type { App, RuntimeEnv, Scope } from './types'
import type { ConsoleInputSchema, ConsoleModelContract, ConsoleRuntimeModel } from './console-contract'

/** No instance-source imports or private catalog: project the resolved runtime kernel. */
export function consoleModel(kernel: KernelRegistry, scope: Scope): ConsoleModelContract {
  const config = kernel.config
  const caps = capabilities(kernel, scope)
  const authority = consoleAuthorization(kernel, scope, caps)
  const presentation = consolePresentation(kernel, scope, authority)
  const registry = kernel.providers.get('console')?.[0]?.consoleRegistry?.(config, scope)
  const console = registry ? presentation.registry(registry) : null
  const entities: ConsoleRuntimeModel['entities'] = Object.fromEntries(Object.entries(config.entities).filter(([name]) => authority.canRead(name)
    || authority.operation(name, 'create') || authority.operation(name, 'update')).map(([name, entity]) => {
    function entityInputSchema(partial = false) {
      const schema = z.toJSONSchema(bodyValidator(entity, partial), { io: 'input' }) as ConsoleInputSchema
      // Preserve sensitivity and the read decision across conversion. Redact only
      // after conversion so server defaults retain their original input requiredness.
      const literalGrants = new WeakMap<object, boolean>()
      schema.properties = Object.fromEntries(Object.entries(schema.properties as Record<string, ConsoleInputSchema>)
        .filter(([field]) => authority.write(name, field, partial ? 'update' : 'create')).map(([field, property]) => {
          const projected: ConsoleInputSchema = { ...property, ...(entity.fields[field].sensitive ? { sensitive: true } : {}) }
          literalGrants.set(projected, authority.literals(name, field))
          if (!authority.defaults(name, field)) delete projected.default
          return [field, projected]
        }))
      if (Array.isArray(schema.required)) schema.required = schema.required.filter(field => Object.hasOwn(schema.properties as object, field))
      return consoleInputSchema(schema, node => authority.schema(node) && literalGrants.get(node) !== false)
    }
    const link = Object.entries(entity.fields).find(([, field]) => field.userLink)
    const rowInvitations = authority.rowInvitations(name)
    const display = authority.canRead(name) && config.ui?.entities[name] ? presentation.display(name, config.ui.entities[name]) : undefined
    const displayField = entity.displayField && authority.read(name, entity.displayField) ? entity.displayField : undefined
    return [name, {
      ...display,
      ...(link ? { accountLink: { field: link[0], entity: link[1].entity! }, rowAccess: kernel.providers.has('members') && authority.read(name, 'id') && authority.grant('invitations.read') } : {}),
      ...(rowInvitations ? { rowInvitations: true } : {}),
      fields: Object.fromEntries(fieldsFor(config, name).filter(field => authority.read(name, field)).map(field => {
        const definition = entity.fields[field]
        const type = fieldType(config, name, field)
        return [field, {
          type, required: definition?.required ?? true, nullable: definition ? !definition.required : false,
          operators: operatorsFor(type),
          ...(definition ? {
            ...(definition.values === undefined || !authority.literals(name, field) ? {} : { values: definition.values }),
            ...(definition.entity === undefined || !authority.canRead(definition.entity) ? {} : { entity: definition.entity }),
            ...(definition.min === undefined ? {} : { min: definition.min }),
            ...(definition.default === undefined || !authority.defaults(name, field) ? {} : { default: definition.default }),
            ...(definition.readOnly === undefined ? {} : { readOnly: definition.readOnly }),
            ...(definition.sensitive === undefined ? {} : { sensitive: definition.sensitive }),
            ...(definition.ui === undefined ? {} : { ui: presentation.fieldUI(name, definition.ui) }),
          } : { readOnly: true }),
        }]
      })),
      columns: Object.keys(entity.fields).filter(field => authority.read(name, field)),
      ...(display?.list?.columns ? { listColumns: display.list.columns.map(column => column.field) } : {}),
      listLimit: Math.min(30, QUERY_LIMITS.root),
      ...(displayField ? { displayField } : {}),
      ...(entity.label && displayField ? { labelDependencies: labelDependencies(config, name).filter(dependency => authority.read(dependency.entity, dependency.field)) } : {}),
      relations: Object.fromEntries(Object.entries(entity.relations).filter(([key]) => authority.relation(name, key)).map(([key, relation]) => [key, {
        entity: relation.entity, field: relation.field, cardinality: relation.many ? '1:n' as const : 'n:1' as const,
        ...(relation.through ? { through: relation.through } : {}),
        ...(relation.many ? { quantifiers: ['some', 'none'] } : {}),
      }])),
      commandsOnly: entity.commandsOnly ?? false,
      checks: entity.checks.filter(check => authority.read(name, check.left) && authority.read(name, check.right)),
      indexes: [
        { name: `${name}_org_idx`, fields: ['organization_id', 'id'], unique: false },
        ...Object.entries(entity.fields).filter(([, field]) => field.type === 'ref' && !field.computed).map(([field]) => ({
          name: `${name}_${field}_idx`, fields: ['organization_id', field], unique: false,
        })),
      ].filter(index => index.fields.every(field => authority.read(name, field))),
      writeSchema: entityInputSchema(),
      updateSchema: entityInputSchema(true),
      routes: { list: `/o/$orgId/e/${name}`, detail: `/o/$orgId/e/${name}/$id` },
    }]
  }))
  /** Mirrors the console-generated detail page: every relation card that renders t(`relation_<name>`) (groups plan,
   * default 1:n cards, separate to-one cards, to-one include cards). Parity is covered by console-model tests. */
  function detailRelationCards(name: string): string[] {
    const model = entities[name]
    const { detail } = { ...model, ...console?.entities[name] }
    const lists = detail?.lists ?? {}
    const refs = (entity: string) => Object.values(entities[entity]?.fields ?? {}).filter(field => field.type === 'ref').length
    const separate = Object.entries(entities).some(([entity, definition]) => refs(entity) + Object.values(definition.relations).reduce((sum, relation) => sum + 1 + refs(relation.entity), 0) > QUERY_LIMITS.exists)
    const readable = Object.keys(model.fields).filter(field => caps.entities[name]?.readable.includes(field))
    const accountLink = (relation: typeof model.relations[string]) => !!model.accountLink && relation.cardinality === 'n:1' && !relation.through
      && relation.field === model.accountLink.field && relation.entity === model.accountLink.entity
    const accessible = (relation: typeof model.relations[string]) => {
      const target = caps.entities[relation.entity]
      const fk = caps.entities[relation.cardinality === '1:n' ? relation.entity : name]
      return !!target?.operations.includes('read') && target.readable.includes('id') && !!fk?.readable.includes(relation.field)
        && (!relation.through || !!caps.entities[relation.through.entity]?.operations.includes('read') && !!caps.entities[relation.through.entity]?.readable.includes('id') && target.readable.includes(relation.through.field))
    }
    const entries = Object.entries(model.relations)
    const through = entries.some(([, relation]) => relation.through)
    if (detail?.groups) return entries.filter(([key, relation]) => Object.hasOwn(detail.relations ?? {}, key) && !accountLink(relation) && accessible(relation) && !lists[key]).map(([key]) => key)
    const shown = new Set(entries.filter(([key, relation]) => accessible(relation) && !accountLink(relation) && !lists[key]
      && (relation.cardinality === '1:n' || (separate || detail || through) && !(detail?.fields ?? readable).includes(relation.field))).map(([key]) => key))
    if (!separate && !detail && !through) for (const [key, relation] of entries.slice(0, QUERY_LIMITS.relations)) {
      if (relation.cardinality === 'n:1' && !relation.through && accessible(relation) && !accountLink(relation)) shown.add(key)
    }
    return [...shown]
  }
  return {
    contractVersion: 2,
    model: {
      instance: config.id, revision: config.revision,
      ...(config.displayName ? { displayName: config.displayName } : {}),
      locale: config.locale, timeZone: config.timeZone,
      ...(config.enumLabels || Object.values(config.entities).some(entity => entity.displayExpression) ? { enumLabels: Object.fromEntries([...new Set(['en', 'cs', ...Object.keys(config.enumLabels ?? {})])].flatMap(language => {
        const labels = config.enumLabels?.[language] ?? {}
        // Catalogs use language -> translation key, matching query search and i18next.
        const keys = new Set(Object.entries(config.entities).flatMap(([name, entity]) => Object.entries(entity.fields)
          .filter(([field]) => authority.literals(name, field)).flatMap(([, field]) => {
            const values = field.type === 'enum' ? (field.values ?? []).map(value => `value_${value}`) : field.type === 'bool' ? ['yes', 'no'] : []
            return values.flatMap(key => [key, `${key}_${name}`])
          })))
        for (const name of Object.keys(config.entities)) {
          if (authority.canRead(name)) for (const prefix of ['entity', 'entitySingular', 'entityObject']) keys.add(`${prefix}_${name}`)
          // A caption names a field and discloses no value, so a sensitive field keeps its name for
          // everyone who can read or write it. Help text and option values stay behind `literals`.
          for (const field of fieldsFor(config, name)) {
            if (authority.read(name, field) || authority.write(name, field, 'create') || authority.write(name, field, 'update')) keys.add(`field_${field}_${name}`)
            if (authority.literals(name, field)) keys.add(`fieldHelp_${field}_${name}`)
          }
        }
        // Captions of projected detail cards (canonical or contributed): configured list labels and
        // the relation captions of exactly the relation cards the generated detail renders.
        for (const [name, projected] of Object.entries(entities)) {
          for (const detail of [projected.detail, console?.entities[name]?.detail]) for (const list of Object.values(detail?.lists ?? {})) keys.add(list.label)
          if (authority.canRead(name)) for (const key of detailRelationCards(name)) { keys.add(`relation_${key}`); keys.add(`relation_${key}_${name}`) }
        }
        // Reuse the authorized display projection so pruned form sections cannot leak captions.
        for (const entity of Object.values(entities)) for (const section of entity.sections ?? []) keys.add(section.label)
        // Only captions referenced by the authorized registry enter this actor's dictionary.
        for (const page of console?.pages ?? []) {
          for (const widget of page.widgets ?? []) keys.add(widget.label)
          for (const action of page.actions ?? []) { keys.add(action.label); if (action.description) keys.add(action.description) }
        }
        const dictionary = Object.fromEntries(Object.entries(labels).filter(([key]) => keys.has(key)))
        for (const [name, entity] of Object.entries(config.entities)) if (entity.displayExpression && entity.displayField && authority.read(name, entity.displayField)) {
          const title = labels[`entitySingular_${name}`] ?? labels[`entity_${name}`] ?? name.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase())
          dictionary[`field_${entity.displayField}_${name}`] ??= title
          dictionary[`listField_${entity.displayField}_${name}`] = dictionary[`field_${entity.displayField}_${name}`]
        }
        // An uncaptioned relation card is named after its reference field or its target entity, using
        // only captions this actor already receives. Cards that share a target add their reference
        // field. Without a distinct name the card keeps the one derived from its key.
        for (const name of Object.keys(entities)) if (authority.canRead(name)) {
          const cards = detailRelationCards(name).map(key => ({ key, relation: entities[name].relations[key] }))
          const toMany = (relation: typeof cards[number]['relation']) => relation.cardinality === '1:n' || !!relation.through
          const titles = cards.map(({ key, relation }) => {
            const explicit = dictionary[`relation_${key}_${name}`] ?? dictionary[`relation_${key}`]
            if (explicit) return explicit
            if (!toMany(relation)) return dictionary[`field_${relation.field}_${name}`]
            const target = dictionary[`entity_${relation.entity}`]
            if (cards.filter(card => toMany(card.relation) && card.relation.entity === relation.entity).length < 2) return target
            const field = relation.through ? undefined : dictionary[`field_${relation.field}_${relation.entity}`]
            return target && field && `${target} (${field})`
          })
          cards.forEach(({ key }, index) => {
            const title = titles[index]
            if (title && !dictionary[`relation_${key}`] && titles.filter(other => other === title).length === 1) dictionary[`relation_${key}_${name}`] ??= title
          })
        }
        return Object.keys(dictionary).length ? [[language, dictionary]] : []
      })) } : {}),
      ...(config.ui ? { ui: presentation.modelUI(config.ui) } : {}),
      limits: QUERY_LIMITS, entities,
      commands: [...kernel.commands.values()].flatMap(command => caps.commands.includes(command.name) && !('system' in command.permission) ? [{
        name: command.name, permission: command.permission, additionalPermissions: command.additionalPermissions ?? [],
        ...(command.ui ? { ui: { ...command.ui, ...(command.ui.placement && !authority.canRead(command.ui.placement.entity) ? { placement: undefined } : {}) } } : {}), inputSchema: consoleInputSchema(z.toJSONSchema(command.input, { io: 'input' }), authority.schema),
      }] : []),
      workflows: [...kernel.workflows.values()].filter(workflow => caps.workflows[workflow.name]?.includes('start')).map(workflow => ({
        name: workflow.name, version: workflow.version, inputSchema: consoleInputSchema(z.toJSONSchema(workflow.input, { io: 'input' }), authority.schema),
      })),
    },
    capabilities: caps,
    console,
  }
}

export function consoleModelRoutes(app: App, kernel: KernelRegistry, env: RuntimeEnv) {
  app.get('/o/:org/console-model', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Vary', 'Cookie, Authorization, X-Organization-Id')
    await next()
  }, scopeMiddleware(env, kernel.config, kernel), c => c.json(consoleModel(kernel, c.get('scope'))))
}
