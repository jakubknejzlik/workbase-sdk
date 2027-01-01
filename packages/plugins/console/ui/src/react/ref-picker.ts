import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { cacheKey, type Client, type RecordData } from '../client'
import type { Translate } from '../i18n'

export type RefChoice = { id: string; text: string }
type Props = {
  client: Client; translate: Translate; name: string; target: string; display: string; value: string | null; text: string
  clearable: boolean; invalid: boolean; describe: (row: RecordData) => string; onChange: (choice: RefChoice | null) => void
}
type Keys = { key: string; preventDefault(): void; stopPropagation(): void }

/** The interaction of the generated console's relation picker, without its component library. */
export function RefPicker({ client, translate, name, target, display, value, text, clearable, invalid, describe, onChange }: Props) {
  const id = useId(), queries = useQueryClient()
  const input = useRef<{ focus(): void } | null>(null), restoring = useRef(false)
  const [open, setOpen] = useState(false), [search, setSearch] = useState(''), [settled, setSettled] = useState(''), [active, setActive] = useState(-1)
  useEffect(() => { const timer = setTimeout(() => setSettled(search), 250); return () => clearTimeout(timer) }, [search])
  const queryKey = [cacheKey('choices', target, { display, search: settled })]
  const query = useInfiniteQuery({ queryKey, enabled: open, initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => client.choices(target, display, settled, pageParam, signal),
    getNextPageParam: page => page.next_cursor ?? undefined })
  const settling = search !== settled, loading = settling || query.isFetching
  const options = settling ? [] : query.data?.pages.flatMap(page => page.data) ?? []
  const more = () => { if (!loading && query.hasNextPage) void query.fetchNextPage() }
  const close = () => { setOpen(false); setSearch(''); setSettled(''); setActive(-1); queries.removeQueries({ queryKey: [queryKey[0]], exact: true }) }
  const refocus = () => { restoring.current = true; input.current?.focus(); restoring.current = false }
  const select = (choice: RefChoice | null) => { onChange(choice); close(); refocus() }
  const pick = (row: RecordData) => select({ id: row.id, text: describe(row) })
  function keys(event: Keys) {
    if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); close() }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); setOpen(true)
      setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))))
    }
    // Enter belongs to the picker, never to the surrounding form.
    if (event.key === 'Enter') { event.preventDefault(); if (!open) setOpen(true); else if (options[active]) pick(options[active]) }
  }
  return h('div', { className: 'wb-picker', onBlur: (event: { currentTarget: { contains(node: never): boolean }; relatedTarget: unknown }) => { if (open && !event.currentTarget.contains(event.relatedTarget as never)) close() } },
    h('div', { className: 'wb-picker-control' },
      h('input', { className: 'wb-control', ref: input, role: 'combobox', autoComplete: 'off', 'aria-label': name, 'aria-invalid': invalid, 'aria-autocomplete': 'list', 'aria-expanded': open, 'aria-controls': open ? id : undefined,
        'aria-activedescendant': open && options[active] ? `${id}-${active}` : undefined, value: open ? search : text, placeholder: open && text ? text : translate('sdk:choose'),
        onFocus: () => { if (!restoring.current) setOpen(true) }, onClick: () => setOpen(true), onKeyDown: keys,
        onChange: (event: { target: { value: string } }) => { setOpen(true); setSearch(event.target.value); setActive(-1) } }),
      clearable && value && h('button', { className: 'wb-control', type: 'button', 'aria-label': translate('sdk:clearValue') + ': ' + name, onClick: () => select(null) }, '×')),
    open && h('div', { className: 'wb-picker-popup' },
      h('div', { id, role: 'listbox', 'aria-label': name, className: 'wb-picker-options',
        onScroll: (event: { currentTarget: { scrollHeight: number; scrollTop: number; clientHeight: number } }) => { const node = event.currentTarget; if (node.scrollHeight - node.scrollTop - node.clientHeight < 50) more() } },
        ...options.map((row, index) => h('div', { role: 'option', id: `${id}-${index}`, key: row.id, 'aria-selected': active === index,
          ref: active === index ? (node: { scrollIntoView?(options: { block: 'nearest' }): void } | null) => node?.scrollIntoView?.({ block: 'nearest' }) : undefined,
          onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(), onClick: () => pick(row) }, describe(row)))),
      loading && h('p', { role: 'status' }, translate('sdk:loading')),
      query.isError && h('p', { className: 'wb-state', role: 'alert' }, translate('sdk:network')),
      !loading && !query.isError && !options.length && h('p', { role: 'status' }, translate('sdk:noResults')),
      query.hasNextPage && !settling && h('button', { className: 'wb-control', type: 'button', disabled: loading,
        // Safari does not focus a clicked button: without this the input blurs and the popup closes first.
        onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(), onClick: more }, translate('sdk:loadMore'))))
}
