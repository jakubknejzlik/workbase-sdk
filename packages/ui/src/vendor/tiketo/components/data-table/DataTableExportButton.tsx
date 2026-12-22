import * as React from 'react'
import { Download } from 'lucide-react'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '../ui/dropdown-menu'
import type { DataTableColumn } from './DataTableColumn'
import { getExportHeaders, getExportRows } from './export/exportUtils'
import { generateCsv } from './export/exportCsv'

/** Host owns authorized fetching, scope lifetime, localization and error reporting. */
export function DataTableExportButton({ getExportData, exportColumns, exportFilename = 'export',
  labels, onError, scope, disabled, selection, summary, columnVisibility = {}, respectColumnVisibilityInExport = false,
}: {
  summary?: { title: string; description: string }
  selection?: { count: number; label: string; getData: (signal: AbortSignal) => Promise<Record<string, unknown>[]> }
  getExportData?: (signal: AbortSignal) => Promise<Record<string, unknown>[]>
  exportColumns?: DataTableColumn<Record<string, unknown>, any>[]
  exportFilename?: string
  labels: { export: string; exporting: string; xlsx: string; csv: string }
  onError: (error: unknown) => void
  scope: string
  disabled?: boolean
  columnVisibility?: Record<string, boolean>
  respectColumnVisibilityInExport?: boolean
}) {
  const [isExporting, setIsExporting] = React.useState(false)
  const active = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => { active.current?.abort(); active.current = null }, [scope])
  const handleExport = async (format: 'xlsx' | 'csv', only = false) => {
    if (!getExportData || !exportColumns || active.current || disabled) return
    const controller = new AbortController()
    active.current = controller
    setIsExporting(true)
    try {
      const headers = getExportHeaders(exportColumns, columnVisibility, respectColumnVisibilityInExport)
      const data = await (only && selection ? selection.getData : getExportData)(controller.signal)
      controller.signal.throwIfAborted()
      const rows = getExportRows(data, exportColumns, columnVisibility, respectColumnVisibilityInExport)
      const now = new Date()
      const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const filename = `${exportFilename}-${date}.${format}`
      if (format === 'xlsx') {
        const { generateXlsx } = await import('./export/exportXlsx')
        controller.signal.throwIfAborted()
        await generateXlsx(headers, rows, filename, controller.signal)
      } else generateCsv(headers, rows, filename)
    } catch (error) {
      if (!controller.signal.aborted) onError(error)
    } finally {
      if (active.current === controller) active.current = null
      setIsExporting(false)
    }
  }
  if (!getExportData || !exportColumns) return null
  const downloadIcon = summary ? <Download aria-hidden="true" className="size-4" /> : null
  return <DropdownMenu>
    <DropdownMenuTrigger asChild><Button type="button" variant="ghost" disabled={disabled || isExporting}>
      <Download aria-hidden="true" className="h-4 w-4" />
      {isExporting ? labels.exporting : labels.export}
    </Button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" collisionPadding={summary ? 12 : undefined} className={summary ? 'w-[271px] max-w-[calc(100vw-24px)]' : undefined}>
      {summary && <DropdownMenuLabel data-list-export-summary="" className="grid gap-1 px-2 py-3 font-normal">
        <span data-export-title="" className="text-xs leading-4">{summary.title}</span>
        <p className="text-[11px] leading-4 text-muted-foreground">{summary.description}</p>
      </DropdownMenuLabel>}
      <DropdownMenuItem className={summary ? 'text-xs leading-4' : undefined} onClick={() => { void handleExport('xlsx') }}>{downloadIcon}{labels.xlsx}</DropdownMenuItem>
      <DropdownMenuItem className={summary ? 'text-xs leading-4' : undefined} onClick={() => { void handleExport('csv') }}>{downloadIcon}{labels.csv}</DropdownMenuItem>
      {!!selection?.count && <><DropdownMenuItem className={summary ? 'text-xs leading-4' : undefined} onClick={() => { void handleExport('csv', true) }}>{downloadIcon}{selection.label} — {labels.csv}</DropdownMenuItem><DropdownMenuItem className={summary ? 'text-xs leading-4' : undefined} onClick={() => { void handleExport('xlsx', true) }}>{downloadIcon}{selection.label} — {labels.xlsx}</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>
}
