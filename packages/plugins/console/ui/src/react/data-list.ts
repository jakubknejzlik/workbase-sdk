import { createElement as h, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { maxOffset, pageSizes } from '../list-state'
import type { Translate } from '../i18n'
import type { RecordData } from '../client'

/** The presentation of the List v2 pattern for the V3 console; data and URL stay with the caller. */
type Media = { matches: boolean; addEventListener(type: 'change', listener: () => void): void; removeEventListener(type: 'change', listener: () => void): void }
type Scroller = { scrollLeft: number; scrollWidth: number; clientWidth: number; firstElementChild: unknown }
type Observer = new (callback: () => void) => { observe(node: unknown): void; disconnect(): void }
const browser = globalThis as unknown as { matchMedia?: (query: string) => Media; ResizeObserver?: Observer; getSelection?: () => { isCollapsed: boolean } | null }
const narrowQuery = '(max-width: 767px)'

/** Stacked rows below the table breakpoint, and where the width cannot be known. */
export function useNarrow() {
  return useSyncExternalStore(changed => {
    const media = browser.matchMedia?.(narrowQuery)
    media?.addEventListener('change', changed)
    return () => media?.removeEventListener('change', changed)
  }, () => browser.matchMedia?.(narrowQuery).matches ?? true, () => true)
}

const paths = {
  sort: ['m7 15 5 5 5-5', 'm7 9 5-5 5 5'], asc: ['m18 15-6-6-6 6'], desc: ['m6 9 6 6 6-6'],
  search: ['m21 21-4.3-4.3', 'M19 11a8 8 0 1 1-16 0a8 8 0 1 1 16 0'], clear: ['M18 6 6 18', 'm6 6 12 12'],
  previous: ['m15 18-6-6 6-6'], next: ['m9 18 6-6-6-6'], add: ['M5 12h14', 'M12 5v14'],
}
export const icon = (name: keyof typeof paths) => h('svg', { className: 'wb-icon', 'aria-hidden': true, viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
  ...paths[name].map(d => h('path', { key: d, d })))

export type DataColumn = {
  key: string
  /** A column without a caption, such as an authored slot, has no header cell of its own. */
  label?: string
  align?: 'right' | 'center'
  sortable?: boolean
  /** The value alone, for a table cell. */
  cell: (record: RecordData) => ReactNode
  /** The captioned value, for a stacked row. */
  stacked: (record: RecordData) => ReactNode
}
export type Sorting = { field?: string; dir: 'asc' | 'desc'; onSort: (field: string) => void }
type RowsProps = { translate: Translate; label: string; title: DataColumn; columns: DataColumn[]; rows: RecordData[]; sorting?: Sorting; onOpen?: (record: RecordData) => void }

const clipped = (node: { title: string; textContent: string | null } | null) => { if (node) node.title = node.textContent ?? '' }

function useOverflow(columns: string) {
  const ref = useRef<Scroller | null>(null)
  const [edge, setEdge] = useState<'start' | 'end' | 'both'>()
  const update = () => {
    const node = ref.current
    if (!node || node.scrollWidth <= node.clientWidth + 1) return setEdge(undefined)
    const start = node.scrollLeft > 1, end = node.scrollLeft + node.clientWidth < node.scrollWidth - 1
    setEdge(start && end ? 'both' : start ? 'start' : 'end')
  }
  useEffect(() => {
    const node = ref.current
    if (!node || !browser.ResizeObserver) return
    const observer = new browser.ResizeObserver(update)
    observer.observe(node); observer.observe(node.firstElementChild)
    update()
    return () => observer.disconnect()
  }, [columns])
  return { ref, edge, update }
}

/** One semantic table with aligned columns, or the stacked rows with captions on a narrow screen. */
export function DataRows({ narrow, ...props }: RowsProps & { narrow: boolean }) {
  if (!narrow) return h(DataTable, props)
  if (!props.rows.length) return null
  return h('ul', { className: 'wb-list' }, ...props.rows.map(record => h('li', { className: 'wb-list-item', key: record.id }, props.title.cell(record),
    ...props.columns.map(column => h('div', { key: column.key }, column.stacked(record))))))
}

function DataTable({ translate, label, title, columns, rows, sorting, onOpen }: RowsProps) {
  const all = [title, ...columns], { ref, edge, update } = useOverflow(all.map(column => column.key).join()), hint = useId()
  function header(column: DataColumn) {
    if (!column.label) return h('td', { key: column.key })
    const sorted = sorting?.field === column.key ? sorting.dir : undefined, caption = hint + column.key
    // The header is named by its caption alone, not by the action of the button in it.
    return h('th', { key: column.key, scope: 'col', 'aria-labelledby': caption, 'data-align': column.align, 'aria-sort': sorted ? sorted === 'asc' ? 'ascending' : 'descending' : undefined },
      sorting && column.sortable
        ? h('button', { type: 'button', className: 'wb-sort', 'aria-label': translate('sdk:sortColumn', { column: column.label }), title: column.label, onClick: () => sorting.onSort(column.key) }, h('span', { id: caption }, column.label), icon(sorted ?? 'sort'))
        : h('span', { id: caption, title: column.label }, column.label))
  }
  function keys(event: { key: string; target: unknown; currentTarget: unknown; preventDefault(): void }) {
    // Keys of the buttons and links inside the table stay theirs.
    if (event.target !== event.currentTarget || !['Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const node = event.currentTarget as Scroller
    node.scrollLeft = event.key === 'Home' ? 0 : node.scrollWidth
    update()
  }
  function open(record: RecordData, event: { target: unknown }) {
    const target = event.target as { closest(selector: string): unknown }
    if (!(browser.getSelection?.()?.isCollapsed ?? true) || target.closest('a,button,input,select,textarea,[role="button"],[role="link"]')) return
    onOpen!(record)
  }
  return h('div', { className: 'wb-table-block' },
    edge && h('p', { id: hint, className: 'wb-overflow-hint' }, h('span', { 'aria-hidden': true }, edge === 'start' ? '← ' : edge === 'end' ? '→ ' : '↔ '), translate('sdk:listScrollHint')),
    h('div', { ref: ref as never, className: 'wb-table-scroll', role: 'region', tabIndex: 0, 'aria-label': translate('sdk:listScrollRegion'), 'aria-describedby': edge ? hint : undefined, 'data-overflow-edge': edge, onScroll: update, onKeyDown: keys },
      h('table', { className: 'wb-table', 'aria-label': label },
        h('colgroup', null, ...all.map(column => h('col', { key: column.key }))),
        h('thead', null, h('tr', null, ...all.map(header))),
        h('tbody', null, ...rows.map(record => h('tr', { key: record.id, 'data-open': onOpen ? true : undefined, onClick: onOpen ? (event: { target: unknown }) => open(record, event) : undefined },
          ...all.map(column => h('td', { key: column.key, 'data-align': column.align }, h('div', { className: 'wb-cell', ref: clipped as never }, column.cell(record))))))))))
}

/** Typing is committed after a pause, so the URL and the query change once per search. */
export function ListSearch({ translate, value, onChange }: { translate: Translate; value: string; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState(value), sent = useRef(value), commit = useRef(onChange)
  commit.current = onChange
  // A value from elsewhere (Back, a link) replaces the draft; the echo of our own commit does not.
  useEffect(() => { if (value !== sent.current) { sent.current = value; setDraft(value) } }, [value])
  const send = (next: string) => { sent.current = next; commit.current(next) }
  useEffect(() => {
    if (draft === sent.current) return
    const timer = setTimeout(() => send(draft), 500)
    return () => clearTimeout(timer)
  }, [draft])
  return h('div', { className: 'wb-list-search' }, icon('search'),
    h('input', { className: 'wb-control', type: 'text', role: 'searchbox', maxLength: 2000, 'aria-label': translate('sdk:search'), placeholder: translate('sdk:search'), value: draft, onChange: (event: { target: { value: string } }) => setDraft(event.target.value) }),
    draft && h('button', { type: 'button', className: 'wb-list-search-clear', 'aria-label': translate('sdk:clearSearch'), onClick: () => { setDraft(''); send('') } }, icon('clear')))
}

type FooterProps = { translate: Translate; language?: string; total: number; page: number; size: number; busy: boolean; onPage: (page: number) => void; onSize: (size: number) => void }
/** The exact total of the server and numbered pages of the offset list. */
export function ListFooter({ translate, language, total, page, size, busy, onPage, onSize }: FooterProps) {
  const number = new Intl.NumberFormat(language === 'cs' ? 'cs-CZ' : language || 'en')
  const pages = Math.min(Math.max(1, Math.ceil(total / size)), Math.floor(maxOffset / size) + 1)
  const numbers = [...new Set([1, page - 2, page - 1, page, page + 1, page + 2, pages])].filter(value => value >= 1 && value <= pages).sort((a, b) => a - b)
  const button = (label: string | undefined, target: number, disabled: boolean, content: ReactNode, extra?: Record<string, unknown>) =>
    h('button', { type: 'button', className: 'wb-page-button', 'aria-label': label, disabled: busy || disabled, onClick: () => onPage(target), ...extra }, content)
  return h('footer', { className: 'wb-list-footer' },
    h('p', { className: 'wb-list-count', role: 'status' }, translate('sdk:listRange', { start: number.format(total ? Math.min((page - 1) * size + 1, total) : 0), end: number.format(Math.min(page * size, total)), total: number.format(total) })),
    h('div', { className: 'wb-list-pages' },
      h('label', null, translate('sdk:rowsPerPage'), h('select', { 'aria-label': translate('sdk:rowsPerPage'), value: size, disabled: busy, onChange: (event: { target: { value: string } }) => onSize(Number(event.target.value)) },
        ...pageSizes.map(value => h('option', { key: value, value }, String(value))))),
      h('div', { className: 'wb-paging' },
        h('span', { className: 'wb-page-counter' }, page + ' / ' + pages),
        button(translate('sdk:previousPage'), page - 1, page <= 1, icon('previous')),
        ...numbers.map((value, index) => h('span', { key: value, className: 'wb-page-number', 'data-distance': Math.min(Math.abs(value - page), 2) },
          index > 0 && value > numbers[index - 1] + 1 && h('span', { 'aria-hidden': true }, '…'),
          button(undefined, value, false, String(value), { 'aria-current': value === page ? 'page' : undefined }))),
        button(translate('sdk:nextPage'), page + 1, page >= pages, icon('next')))))
}
