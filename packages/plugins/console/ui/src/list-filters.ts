import type { ViewCondition } from './index'

/** Filters and configured views of a list page: what the URL keeps and what the query asks. */
export type FilterKind = 'enum' | 'ref' | 'bool' | 'datetime' | 'number'
export const periods = ['today', 'this_week', 'this_month', 'this_year'] as const
export type Period = typeof periods[number]
export function filterKind(field: { type: string; userLink?: boolean }): FilterKind | undefined {
  if (field.userLink) return undefined
  if (field.type === 'int' || field.type === 'float') return 'number'
  return field.type === 'enum' || field.type === 'ref' || field.type === 'bool' || field.type === 'datetime' ? field.type : undefined
}
/** An enum keeps its values, a reference one identifier, a range its bounds. */
export type DateRange = { from?: string; to?: string }
export type NumberRange = { min?: number; max?: number }
export type FilterValue = string[] | string | boolean | DateRange | NumberRange
export type FilterValues = Record<string, FilterValue>
type Fields = Record<string, { type: string; userLink?: boolean; values?: string[] }>

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const localDay = (value: unknown, offset = 0): Date | undefined => {
  const parts = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!parts) return undefined
  const [year, month, day] = parts.slice(1).map(Number)
  const date = new Date(2000, 0, 1)
  date.setFullYear(year, month - 1, day)
  if (date.getMonth() !== month - 1 || date.getDate() !== day) return undefined
  date.setDate(day + offset)
  return date
}
function parseValue(kind: FilterKind, type: string, raw: unknown, values: string[] = []): FilterValue | undefined {
  if (kind === 'enum') {
    const chosen = Array.isArray(raw) ? values.filter(value => raw.includes(value)) : []
    return chosen.length ? chosen : undefined
  }
  if (kind === 'ref') return typeof raw === 'string' && raw && raw.length <= 2000 ? raw : undefined
  if (kind === 'bool') return typeof raw === 'boolean' ? raw : undefined
  if (!object(raw)) return undefined
  const range: Record<string, string | number> = {}
  for (const key of kind === 'datetime' ? ['from', 'to'] : ['min', 'max']) {
    const value = raw[key]
    if (kind === 'datetime' ? !!localDay(value) : typeof value === 'number' && Number.isFinite(value) && (type !== 'int' || Number.isSafeInteger(value))) range[key] = value as string | number
  }
  return Object.keys(range).length ? range : undefined
}
/** Reads the `filters` URL value. Anything unknown or invalid is dropped; no value of a URL is an error.
 * `names` are the filters this user sees, in their configured order.
 */
export function parseFilters(raw: unknown, fields: Fields, names: readonly string[]): FilterValues {
  let input = raw
  if (typeof raw === 'string') { try { input = JSON.parse(raw) } catch { return {} } }
  if (!object(input)) return {}
  const result: FilterValues = {}
  for (const name of names) {
    const field = Object.hasOwn(fields, name) ? fields[name] : undefined, kind = field && filterKind(field)
    const value = kind && Object.hasOwn(input, name) ? parseValue(kind, field!.type, input[name], field!.values) : undefined
    if (value !== undefined) result[name] = value
  }
  return result
}
/** The query conditions of the chosen filters. Dates are whole days of the browser's time zone. */
export function filterWhere(values: FilterValues, fields: Fields): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => {
    const kind = filterKind(fields[name])
    if (kind === 'enum') return [name, { in: value }]
    if (kind === 'ref' || kind === 'bool') return [name, { eq: value }]
    if (kind === 'number') {
      const { min, max } = value as NumberRange
      return [name, { ...(min === undefined ? {} : { gte: min }), ...(max === undefined ? {} : { lte: max }) }]
    }
    const { from, to } = value as DateRange
    return [name, { ...(from ? { gte: localDay(from)!.toISOString() } : {}), ...(to ? { lt: localDay(to, 1)!.toISOString() } : {}) }]
  }))
}
/** The stored instants of a period around `now` in the browser's time zone; weeks start on Monday. */
export function periodRange(period: Period, now: Date): { gte: string; lt: string } {
  const year = now.getFullYear(), month = now.getMonth(), day = now.getDate(), monday = day - (now.getDay() + 6) % 7
  const [start, end] = period === 'today' ? [new Date(year, month, day), new Date(year, month, day + 1)]
    : period === 'this_week' ? [new Date(year, month, monday), new Date(year, month, monday + 7)]
    : period === 'this_month' ? [new Date(year, month, 1), new Date(year, month + 1, 1)]
    : [new Date(year, 0, 1), new Date(year + 1, 0, 1)]
  return { gte: start.toISOString(), lt: end.toISOString() }
}
/** The query conditions of a view. `linked` holds, for each `me` field, the records of the signed-in person. */
export function viewWhere(where: Record<string, ViewCondition> = {}, linked: Record<string, string[]>, now: Date): Record<string, Record<string, unknown>> {
  return Object.fromEntries(Object.entries(where).map(([name, { me, period, ...operators }]) =>
    [name, me ? { in: linked[name] ?? [] } : period ? periodRange(period, now) : operators]))
}
/** View and filters narrow each other. */
export function combineWhere(...conditions: Record<string, unknown>[]): Record<string, unknown> | undefined {
  const present = conditions.filter(condition => Object.keys(condition).length)
  return present.length > 1 ? { and: present } : present[0]
}
