/** Synthetic entities covering every stored field type, default, check, reference and unique constraint. */
export const tricky = ["it's", '#name#', '!!!"x"', 'a\\b', 'line\nbreak', 'x, y) --']
export const entities = {
  groups: { fields: { name: { type: 'string' as const, required: true } } },
  items: {
    fields: {
      title: { type: 'string' as const, required: true },
      note: { type: 'text' as const, default: "it's a \\ #note#" },
      empty: { type: 'string' as const, default: null },
      due: { type: 'datetime' as const, default: '2026-01-01T00:00:00Z' },
      quantity: { type: 'int' as const, required: true, default: 3, min: 1 },
      delta: { type: 'int' as const, min: -5 },
      price: { type: 'float' as const, default: 1.5e-7, min: 0 },
      done: { type: 'bool' as const, required: true, default: false },
      flag: { type: 'bool' as const, default: true },
      status: { type: 'enum' as const, required: true, values: ['open', ...tricky], default: 'open' },
      low: { type: 'int' as const }, high: { type: 'int' as const },
      group: { type: 'ref' as const, entity: 'groups' },
      parent: { type: 'ref' as const, entity: 'items' },
    },
    checks: [{ left: 'low', op: '<=' as const, right: 'high' }, { left: 'high', op: '>=' as const, right: 'low' }],
    constraints: [
      { kind: 'unique' as const, name: 'title_unique', fields: ['title', 'group'] },
      { kind: 'unique' as const, name: 'open_title', fields: ['title'], where: { field: 'status', op: 'eq' as const, value: "it's" } },
      { kind: 'unique' as const, name: 'marked_title', fields: ['title'], where: { field: 'status', op: 'eq' as const, value: '#name#' } },
      { kind: 'unique' as const, name: 'done_title', fields: ['title'], where: { field: 'done', op: 'eq' as const, value: true } },
      { kind: 'unique' as const, name: 'single_quantity', fields: ['title'], where: { field: 'quantity', op: 'eq' as const, value: 1 } },
    ],
  },
}
export const inline = { id: 'released', revision: 1, entities }
/** Application accounts use the users table with local credentials. */
export const accounts = {
  id: 'released_accounts', revision: 1, account: { entity: 'users' as const },
  entities: { users: { fields: { name: { type: 'string' as const }, active: { type: 'bool' as const, default: true } } } },
}
/** The same entities before any unique constraint, so a table can still be rebuilt. */
export const unconstrained = { ...inline, id: 'released_plain', entities: { ...entities, items: { ...entities.items, constraints: [] as typeof entities.items.constraints } } }
