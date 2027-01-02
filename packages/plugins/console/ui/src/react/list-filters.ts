import { createElement as h, useEffect, useRef, useState, type ReactNode } from 'react'
import { filterKind, type DateRange, type FilterValue, type FilterValues, type NumberRange } from '../list-filters'
import type { Client, EntityMeta, RecordData } from '../client'
import type { Translate } from '../i18n'
import { RefPicker } from './ref-picker'
import { icon } from './data-list'

/** The filter controls of a list page: a panel applied as one change, and the chips of what applies. */
type Focusable = { focus(): void }

export function ListViews({ translate, views, active, onChange }: { translate: Translate; views: { id: string; text: string }[]; active: string; onChange: (id: string) => void }) {
  return h('div', { className: 'wb-list-views', role: 'group', 'aria-label': translate('sdk:listViews') },
    ...views.map(view => h('button', { key: view.id, type: 'button', className: 'wb-list-view-button', 'aria-pressed': view.id === active, onClick: () => { if (view.id !== active) onChange(view.id) } }, view.text)))
}

export type FilterContext = {
  client: Client; translate: Translate; entity: string; metadata: EntityMeta; language?: string
  /** The field a referenced record is shown by, and how its value reads. */
  describe: (field: string, row: RecordData) => string
  /** The chosen referenced records by field; absent while they load. */
  references: Record<string, string>
}
const caption = (ctx: FilterContext, field: string) => ctx.translate('domain:field.' + ctx.entity + '.' + field)
const choice = (ctx: FilterContext, field: string, value: string) => ctx.translate('domain:enum.' + ctx.entity + '.' + field + '.' + value)

type Draft = Record<string, unknown>
const toDraft = (values: FilterValues): Draft => Object.fromEntries(Object.entries(values).map(([name, value]) =>
  [name, typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).map(([key, bound]) => [key, String(bound)])) : value]))
function fromDraft(draft: Draft, metadata: EntityMeta): FilterValues {
  const result: FilterValues = {}
  for (const [name, value] of Object.entries(draft)) {
    const kind = filterKind(metadata.fields[name])
    if (kind === 'enum') { if ((value as string[]).length) result[name] = value as string[] }
    else if (kind === 'ref') { if (value) result[name] = value as string }
    else if (kind === 'bool') { if (typeof value === 'boolean') result[name] = value }
    else {
      const bounds = Object.entries(value as Record<string, string>).filter(([, text]) => text !== '').map(([key, text]) => [key, kind === 'number' ? Number(text) : text])
      if (bounds.length) result[name] = Object.fromEntries(bounds)
    }
  }
  return result
}

type PanelProps = FilterContext & { id: string; names: string[]; values: FilterValues; onApply: (values: FilterValues) => void; onCancel: () => void }
/** A draft until **Apply**; **Cancel** and Escape leave the list as it was. */
export function FilterPanel({ id, names, values, onApply, onCancel, ...ctx }: PanelProps) {
  const { translate, metadata } = ctx
  const [draft, setDraft] = useState<Draft>(() => toDraft(values)), [picked, setPicked] = useState<Record<string, string>>({})
  const form = useRef<{ querySelector(selector: string): Focusable | null } | null>(null)
  useEffect(() => { form.current?.querySelector('input,select')?.focus() }, [])
  const set = (name: string, value: unknown) => setDraft(current => ({ ...current, [name]: value }))
  function control(name: string): ReactNode {
    const field = metadata.fields[name], kind = filterKind(field), text = caption(ctx, name)
    if (kind === 'enum') {
      const chosen = (draft[name] ?? []) as string[]
      return h('fieldset', { className: 'wb-filter' }, h('legend', null, text), ...field.values!.map(value => h('label', { key: value, className: 'wb-filter-option' },
        h('input', { type: 'checkbox', checked: chosen.includes(value), onChange: () => set(name, field.values!.filter(item => item === value ? !chosen.includes(value) : chosen.includes(item))) }), choice(ctx, name, value))))
    }
    if (kind === 'ref') {
      const value = (draft[name] ?? null) as string | null
      return h('div', { className: 'wb-filter' }, h('span', { className: 'wb-filter-label' }, text),
        h(RefPicker, { client: ctx.client, translate, name: text, target: field.ref!, display: field.refDisplay!, value,
          text: value === null ? '' : picked[name] ?? ctx.references[name] ?? '', clearable: true, invalid: false, describe: row => ctx.describe(name, row),
          onChange: selected => { if (selected) setPicked(current => ({ ...current, [name]: selected.text })); set(name, selected?.id ?? null) } }))
    }
    if (kind === 'bool') return h('label', { className: 'wb-filter' }, h('span', { className: 'wb-filter-label' }, text),
      h('select', { className: 'wb-control', 'aria-label': text, value: draft[name] === undefined ? '' : String(draft[name]), onChange: (event: { target: { value: string } }) => set(name, event.target.value === '' ? undefined : event.target.value === 'true') },
        h('option', { value: '' }, translate('sdk:listAny')), h('option', { value: 'true' }, translate('sdk:true')), h('option', { value: 'false' }, translate('sdk:false'))))
    const range = (draft[name] ?? {}) as Record<string, string>
    const bound = (key: string, label: string) => h('label', { className: 'wb-filter-bound' }, h('span', null, translate(label)),
      h('input', { className: 'wb-control', type: kind === 'datetime' ? 'date' : 'number', step: kind === 'number' ? field.type === 'int' ? 1 : 'any' : undefined,
        'aria-label': `${text}: ${translate(label)}`, value: range[key] ?? '', onChange: (event: { target: { value: string } }) => set(name, { ...range, [key]: event.target.value }) }))
    return h('fieldset', { className: 'wb-filter' }, h('legend', null, text), h('div', { className: 'wb-filter-range' },
      ...(kind === 'datetime' ? [bound('from', 'sdk:listFrom'), bound('to', 'sdk:listTo')] : [bound('min', 'sdk:listMin'), bound('max', 'sdk:listMax')])))
  }
  return h('form', { id, ref: form as never, className: 'wb-filter-panel', 'aria-label': translate('sdk:listFilters'),
    onSubmit: (event: { preventDefault(): void }) => { event.preventDefault(); onApply(fromDraft(draft, metadata)) },
    // An open reference picker takes Escape first.
    onKeyDown: (event: { key: string; preventDefault(): void }) => { if (event.key === 'Escape') { event.preventDefault(); onCancel() } } },
    h('div', { className: 'wb-filter-grid' }, ...names.map(name => h('div', { key: name }, control(name)))),
    h('div', { className: 'wb-actions' },
      h('button', { className: 'wb-control', 'data-primary': true, type: 'submit' }, translate('sdk:listFilterApply')),
      h('button', { className: 'wb-control', type: 'button', onClick: onCancel }, translate('sdk:cancel'))))
}

function chipText(ctx: FilterContext, name: string, value: FilterValue): string {
  const field = ctx.metadata.fields[name], kind = filterKind(field), locale = ctx.language === 'cs' ? 'cs-CZ' : ctx.language
  if (kind === 'enum') return (value as string[]).map(item => choice(ctx, name, item)).join(', ')
  if (kind === 'ref') return ctx.references[name] ?? '…'
  if (kind === 'bool') return ctx.translate('sdk:' + value)
  if (kind === 'number') {
    const { min, max } = value as NumberRange, number = new Intl.NumberFormat(locale, { maximumFractionDigits: 20 })
    return [min === undefined ? '' : '≥ ' + number.format(min), max === undefined ? '' : '≤ ' + number.format(max)].filter(Boolean).join(', ')
  }
  const { from, to } = value as DateRange, date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const day = (text: string) => date.format(new Date(text + 'T00:00:00Z'))
  return [from && `${ctx.translate('sdk:listFrom')} ${day(from)}`, to && `${ctx.translate('sdk:listTo')} ${day(to)}`].filter(Boolean).join(' ')
}
export function FilterChips({ values, onRemove, onClear, ...ctx }: FilterContext & { values: FilterValues; onRemove: (name: string) => void; onClear: () => void }) {
  const entries = Object.entries(values)
  if (!entries.length) return null
  return h('div', { className: 'wb-filter-chips', role: 'group', 'aria-label': ctx.translate('sdk:listActiveFilters') },
    ...entries.map(([name, value]) => h('span', { key: name, className: 'wb-filter-chip' }, h('span', null, caption(ctx, name) + ': ' + chipText(ctx, name, value)),
      h('button', { type: 'button', 'aria-label': ctx.translate('sdk:listRemoveFilter', { field: caption(ctx, name) }), onClick: () => onRemove(name) }, icon('clear')))),
    h('button', { className: 'wb-control wb-filter-clear', type: 'button', onClick: onClear }, ctx.translate('sdk:listClearFilters')))
}
