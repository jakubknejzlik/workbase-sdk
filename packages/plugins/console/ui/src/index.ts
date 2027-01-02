import { isList, listKeys } from './list-state'
import type { Period } from './list-filters'
/** Browser-safe data contract. No consumer code is evaluated by these helpers. */
export type ParamSpec = { kind: 'id'; entity: string } | { kind: 'string'; default?: string } | { kind: 'int'; min?: number; default?: number }
export const param = Object.assign((name: string) => ({ kind: 'param' as const, name }), {
  id: (entity: string): ParamSpec => ({ kind: 'id', entity }),
  string: (options: { default?: string } = {}): ParamSpec => ({ kind: 'string', ...options }),
  int: (options: { min?: number; default?: number } = {}): ParamSpec => ({ kind: 'int', ...options }),
})
export type Binding = { kind: 'one' | 'list'; entity: string; bind: Record<string, ReturnType<typeof param>> }
export const one = (entity: string, bind: Binding['bind']): Binding => ({ kind: 'one', entity, bind })
export const list = (entity: string, bind: Binding['bind'] = {}): Binding => ({ kind: 'list', entity, bind })
export function query(): never { throw new Error('query is not in slice 7') }
export function parseParams(specs: Record<string, ParamSpec>, input: Record<string, unknown>): Record<string, string | number> {
  if (Object.keys(input).some(key => !Object.hasOwn(specs, key))) throw new Error('Unexpected params')
  return Object.fromEntries(Object.entries(specs).map(([key, spec]) => {
    // Own keys only: names like constructor must not resolve to Object.prototype members.
    const raw = (Object.hasOwn(input, key) ? input[key] : undefined) ?? (Object.hasOwn(spec, 'default') ? (spec as { default?: unknown }).default : undefined)
    if (spec.kind !== 'int') {
      if (typeof raw !== 'string' || spec.kind === 'id' && !raw.length) throw new Error(`Invalid param ${key}`)
      return [key, raw]
    }
    const value = typeof raw === 'string' && /^-?\d+$/.test(raw) ? Number(raw) : raw
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || spec.min !== undefined && value < spec.min) throw new Error(`Invalid param ${key}`)
    return [key, value]
  }))
}
/** A list page also keeps its sort, direction and paging in the URL. Those keys are read
 * leniently by the list itself; every declared parameter is validated as before.
 */
export function parseSearch(definition: Pick<Page, 'mode' | 'data' | 'search' | 'params' | 'filters' | 'views'>, input: Record<string, unknown>): Record<string, unknown> {
  if (!isList(definition)) return parseParams(definition.search, input)
  const names = listKeys(definition), rest = { ...input }, own: Record<string, unknown> = {}
  for (const name of Object.values(names)) {
    const spec = Object.hasOwn(definition.search, name) ? definition.search[name] : undefined
    if (!spec) {
      if (Object.hasOwn(rest, name)) { own[name] = rest[name]; delete rest[name] }
    } else if (spec.kind === 'string' && Object.hasOwn(rest, name) && typeof rest[name] !== 'string') {
      // A typed link such as `?q=12` reaches a bound text parameter as a number.
      if (typeof rest[name] === 'number' || typeof rest[name] === 'boolean') rest[name] = String(rest[name])
      else delete rest[name]
    }
  }
  return { ...own, ...parseParams(definition.search, rest) }
}
export function buildPath(to: string, params: Record<string, string | number>): string {
  const names = to.split('/').filter(part => part.startsWith('$')).map(part => part.slice(1))
  if (names.some(name => !Object.hasOwn(params, name)) || Object.keys(params).some(name => !names.includes(name))) throw new Error('Missing or extra path params')
  return to.split('/').map(part => {
    if (!part.startsWith('$')) return part
    const value = params[part.slice(1)]
    if (!['string', 'number'].includes(typeof value) || value === '' || typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid path params')
    return encodeURIComponent(value)
  }).join('/')
}
export type EntityShape = { fields: Record<string, { type: string; userLink?: boolean }>; actions?: Record<string, unknown> }
export type Field<E extends EntityShape> = keyof E['fields'] & string
export type PropSpec = { kind: 'field'; type: string } | { kind: 'boolean'; default?: boolean } | { kind: 'when' } | { kind: 'key' } | { kind: 'access' }
export const p = {
  access: (): PropSpec => ({ kind: 'access' }),
  key: (): PropSpec => ({ kind: 'key' }),
  field: (type: string): PropSpec => ({ kind: 'field', type }),
  boolean: (options: { default?: boolean } = {}): PropSpec => ({ kind: 'boolean', ...options }),
  when: (): PropSpec => ({ kind: 'when' }),
}
export type Slot = { contexts: ('record' | 'form' | 'row')[]; props: Record<string, PropSpec>; component: (...args: any[]) => any }
export const defineSlots = <const S extends Record<string, Slot>>(slots: S): S => slots
/** Records of `entity` whose `ref` field points to the record of the detail page. */
export type RelatedNode = { kind: 'related'; entity: string; field: string; columns: string[]; title: string }
export type Span = number | Partial<Record<'xs' | 'sm' | 'md' | 'lg' | 'xl', number>>
export type ActionName<E extends EntityShape> = string extends keyof E['fields'] ? string : E extends { actions: object } ? keyof E['actions'] & string : never
export type Node<F extends string = string, A extends string = string> = F | { kind: 'section' | 'row' | 'columns' | 'tabs' | 'tab'; title?: string; children: Node<F, A>[] } | { kind: 'slot'; id: string; props: Record<string, string | boolean> } | { kind: 'col'; children: Node<F, A>[]; span: Span } | { kind: 'action'; name: A } | RelatedNode
export const col = <F extends string, A extends string = string>(node: Node<F, A>, span: Span): Node<F, A> => ({ kind: 'col', children: [node], span })
export const defineKeys = <const T extends Record<string, readonly string[]>>(keys: T): T => keys
export const slot = (id: string, props: Record<string, string | boolean> = {}): Node<never> => ({ kind: 'slot', id, props })
export const action = <E extends EntityShape = EntityShape>(name: ActionName<E>): { kind: 'action'; name: typeof name } => ({ kind: 'action', name })
export const related = <R extends EntityShape = EntityShape>(entity: string, field: Field<R>, columns: Field<R>[], title: string): RelatedNode => ({ kind: 'related', entity, field, columns, title })
export const layout = <E extends EntityShape>(nodes: Node<Field<E>, ActionName<E>>[]): Node<Field<E>, ActionName<E>>[] => nodes
export type Target = { entity: string; mode: 'list' | 'detail' | 'edit' }
export const link = (entity: string, mode: Target['mode'] = 'detail'): Target => ({ entity, mode })
export const defineNav = <const T extends { title: string; target: Target }[]>(items: T): T => items
export type Page = {
  kind: 'page' | 'customPage'; title: string; params: Record<string, ParamSpec>; search: Record<string, ParamSpec>
  data: Record<string, Binding>; layout: Node[]; entity?: string; mode?: 'list' | 'detail' | 'create' | 'edit'; uses: string[]; omit: string[]
  /** Fields a list page can be filtered by, and its prepared views. */
  filters?: string[]; views?: ViewDefinition[]
  component?: (...args: any[]) => any
}
type PageInput = Pick<Page, 'title'> & Partial<Omit<Page, 'kind' | 'title' | 'component'>>
export const page = (input: PageInput): Page => ({ params: {}, search: {}, data: {}, layout: [], uses: [], omit: [], ...input, kind: 'page' })
export const customPage = (input: PageInput & Required<Pick<Page, 'component' | 'uses'>>): Page => ({ ...page(input), kind: 'customPage' })
/** One condition of a view: query operators, the signed-in person (`me`) or dates relative to today (`period`). */
export type ViewCondition = {
  eq?: string | number | boolean; in?: string[]; gte?: string | number; gt?: string | number; lte?: string | number; lt?: string | number; isNull?: boolean
  me?: true; period?: Period
}
export type ViewDefinition<F extends string = string> = { id: string; title: string; where?: Partial<Record<F, ViewCondition>>; sort?: { key: F; direction: 'asc' | 'desc' }; default?: boolean }
type EntityOptions<E extends EntityShape> = Omit<PageInput, 'entity' | 'mode' | 'layout' | 'omit' | 'filters' | 'views'> & { layout?: Node<Field<E>, ActionName<E>>[]; omit?: Field<E>[] }
type ListOptions<E extends EntityShape> = EntityOptions<E> & { filters?: Field<E>[]; views?: ViewDefinition<Field<E>>[] }
export const entityListPage = <E extends EntityShape = EntityShape>(entity: string, options: ListOptions<E>): Page => page({ ...options as EntityOptions<E>, entity, mode: 'list', data: { records: list(entity), ...options.data } })
export const entityCreatePage = <E extends EntityShape = EntityShape>(entity: string, options: EntityOptions<E>): Page => page({ ...options, entity, mode: 'create' })
function recordPage<E extends EntityShape>(mode: 'detail' | 'edit', entity: string, options: EntityOptions<E> & { recordParam: string }): Page {
  const { recordParam, ...input } = options
  return page({ ...input, entity, mode, params: { [recordParam]: param.id(entity), ...input.params }, data: { record: one(entity, { id: param(recordParam) }), ...input.data } })
}
export const entityDetailPage = <E extends EntityShape = EntityShape>(entity: string, options: EntityOptions<E> & { recordParam: string }): Page => recordPage('detail', entity, options)
export const entityEditPage = <E extends EntityShape = EntityShape>(entity: string, options: EntityOptions<E> & { recordParam: string }): Page => recordPage('edit', entity, options)
