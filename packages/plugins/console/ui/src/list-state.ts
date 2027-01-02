import type { Page } from './index'

/** Search, sort, direction and paging of a list page, as kept in its URL. */
export const pageSizes = [10, 20, 25, 30, 50, 100] as const
export const defaultPageSize = 25
/** The server refuses a larger offset before it reads any row. */
export const maxOffset = 10_000
const maxSearch = 2000
const settings = ['search', 'sort', 'dir', 'page', 'size'] as const
export type ListSetting = typeof settings[number] | 'view' | 'filters'
export type ListKeys = Record<ListSetting, string>
type Definition = Pick<Page, 'mode' | 'data' | 'search' | 'params' | 'filters' | 'views'>

const binding = (definition: Definition) => Object.values(definition.data).find(value => value.kind === 'list')
export const isList = (definition: Definition) => definition.mode ? definition.mode === 'list' : Object.values(definition.data)[0]?.kind === 'list'

/** The URL name of each setting: the parameter the page binds it to, otherwise its own name.
 * A search parameter the page declares for something else keeps its name.
 */
export function listKeys(definition: Definition): ListKeys {
  const bind = binding(definition)?.bind ?? {}
  // Only a page that declares views or filters owns their URL names.
  const own: ListSetting[] = [...settings, ...(definition.views?.length ? ['view' as const] : []), ...(definition.filters?.length ? ['filters' as const] : [])]
  return Object.fromEntries(own.map(setting => {
    const bound = bind[setting]?.name
    if (bound && Object.hasOwn(definition.search, bound)) return [setting, bound]
    return [setting, Object.hasOwn(definition.search, setting) || Object.hasOwn(definition.params, setting) ? 'list_' + setting : setting]
  })) as ListKeys
}

/** URL values arrive as the router decoded them: `?search=12` is a number. */
const scalar = (value: unknown) => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined
const positive = (value: unknown) => {
  const text = scalar(value)
  return text && /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : undefined
}

export type ListState = { search: string; sort?: string; dir: 'asc' | 'desc'; page: number; size: number }
/** Anything invalid reads as the default; no value of a URL is an error.
 * `sortable` holds the fields of the columns the list shows.
 */
export function listState(raw: Partial<Record<ListSetting, unknown>>, sortable: readonly string[]): ListState {
  const sort = scalar(raw.sort), requested = positive(raw.size)
  const size = pageSizes.find(value => value === requested) ?? defaultPageSize
  const page = positive(raw.page) ?? 1
  return {
    search: (scalar(raw.search) ?? '').slice(0, maxSearch),
    sort: sort && sortable.includes(sort) ? sort : undefined,
    dir: raw.dir === 'desc' ? 'desc' : 'asc',
    page: (page - 1) * size > maxOffset ? 1 : page,
    size,
  }
}
