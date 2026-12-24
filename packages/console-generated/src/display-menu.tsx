import { Button } from '@workbasehq/ui/components/ui/button'
import { ColumnsIcon } from '@workbasehq/ui'
import { Checkbox } from '@workbasehq/ui/components/ui/checkbox'
import { Popover, PopoverContent, PopoverTrigger } from '@workbasehq/ui/components/ui/popover'
import { useLayoutEffect, useRef, useState } from 'react'

export interface DisplayColumn { id: string; label: string; visible: boolean; fixed?: boolean }
export interface DisplayLabels { trigger: string; heading: string; hint: string; compact: string; reset: string; moveUp: (column: string) => string; moveDown: (column: string) => string }
/** Controlled display preference. It is not a permission and never reaches the query or saved views. */
export function DisplayMenu({ columns, compact, labels, onToggle, onMove, onCompact, onReset }: { columns: DisplayColumn[]; compact: boolean; labels: DisplayLabels; onToggle: (id: string, visible: boolean) => void; onMove: (id: string, direction: -1 | 1) => void; onCompact: (compact: boolean) => void; onReset: () => void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button ref={trigger} type="button" title={labels.trigger} variant="ghost"><ColumnsIcon aria-hidden="true" className="size-4" />{labels.trigger}</Button></PopoverTrigger>
    <PopoverContent data-list-display="" role="dialog" aria-label={labels.heading} align="end" collisionPadding={12} className="flex max-h-[min(75dvh,var(--radix-popover-content-available-height))] w-80 min-w-70 max-w-82.5 flex-col gap-0 overflow-hidden">
      <DisplayBody columns={columns} compact={compact} labels={labels} onToggle={onToggle} onMove={onMove} onCompact={onCompact} onReset={() => { onReset(); setOpen(false) }} />
    </PopoverContent>
  </Popover>
}

/** Internal body shared by the standalone settings control and the list View popover. */
export type DisplayBodyProps = Parameters<typeof DisplayMenu>[0]
export function DisplayBody({ columns, compact, labels, onToggle, onMove, onCompact, onReset, composed = false }: DisplayBodyProps & { composed?: boolean }) {
  const rows = useRef(new Map<string, HTMLDivElement>())
  const moved = useRef<{ id: string; direction: -1 | 1 } | null>(null)
  // Standalone Settings/Display moves only visible columns; the combined View panel intentionally lets hidden slots move too.
  const visible = columns.filter(column => !column.fixed && (composed || column.visible))
  useLayoutEffect(() => {
    if (!moved.current) return
    const row = rows.current.get(moved.current.id)
    // At an end the activated button becomes disabled; keep focus on the same column's other control.
    const target = row?.querySelector<HTMLButtonElement>(`[data-move="${moved.current.direction}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>('button[data-move]:not(:disabled)')
    target?.focus()
    moved.current = null
  }, [columns])
  return <>
    {!composed && <DisplayHeader labels={labels} />}
    <div data-list-display-columns="" className={composed ? "grid auto-rows-max divide-y border-t" : "grid auto-rows-max max-h-82.5 min-h-0 divide-y border-t overflow-y-auto"}>
      {columns.map(column => <div key={column.id} ref={row => { if (row) rows.current.set(column.id, row); else rows.current.delete(column.id) }} data-fixed={column.fixed || undefined} className="flex min-h-8 items-center gap-2 px-2 py-3.5 text-xs">
        {column.fixed ? <span className="flex min-w-0 flex-1 items-center gap-2"><span aria-hidden="true" className="w-4 shrink-0 text-center text-primary">•</span><span className="min-w-0 break-words [overflow-wrap:anywhere]">{column.label}</span></span> : <label className="flex min-w-0 flex-1 items-center gap-2"><Checkbox checked={column.visible} onCheckedChange={value => onToggle(column.id, value === true)} /><span className="min-w-0 break-words [overflow-wrap:anywhere]">{column.label}</span></label>}
        {([-1, 1] as const).map(direction => <Button key={direction} data-move={direction} type="button" variant="outline" size="icon-sm" aria-label={direction === -1 ? labels.moveUp(column.label) : labels.moveDown(column.label)} disabled={column.fixed || (!composed && !column.visible) || visible.indexOf(column) + direction < 0 || visible.indexOf(column) + direction >= visible.length} onClick={() => { moved.current = { id: column.id, direction }; onMove(column.id, direction) }}><svg aria-hidden="true" className="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={direction === -1 ? 'M12 19V5m-6 6 6-6 6 6' : 'M12 5v14m-6-6 6 6 6-6'} /></svg></Button>)}
      </div>)}
    </div>
    {!composed && <DisplayFooter compact={compact} labels={labels} onCompact={onCompact} onReset={onReset} />}
  </>
}

/** Pinned chrome shared by standalone Columns and the composed View. */
export function DisplayHeader({ labels }: Pick<DisplayBodyProps, 'labels'>) {
  return <div className="grid shrink-0 gap-4 px-2 pb-2"><p data-list-display-heading="" className="text-xs font-normal">{labels.heading}</p><p className="text-xs text-muted-foreground">{labels.hint}</p></div>
}
export function DisplayFooter({ compact, labels, onCompact, onReset }: Pick<DisplayBodyProps, 'compact' | 'labels' | 'onCompact' | 'onReset'>) {
  return <div data-list-display-footer="" className="grid shrink-0 gap-2 border-t px-2 pt-2">
      <label className="flex min-h-8 items-center gap-2 text-xs"><Checkbox checked={compact} onCheckedChange={value => onCompact(value === true)} />{labels.compact}</label>
      <Button type="button" variant="ghost" className="justify-start" onClick={onReset}>{labels.reset}</Button>
    </div>
}
