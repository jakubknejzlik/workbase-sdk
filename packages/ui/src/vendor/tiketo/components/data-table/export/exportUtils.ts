import type { DataTableColumn } from '../DataTableColumn'

/** Configured data columns export regardless of presentation visibility by default. */
function selectExportColumns(
  columns: DataTableColumn<any, any>[],
  columnVisibility: Record<string, boolean>,
  respectColumnVisibility: boolean
): DataTableColumn<any, any>[] {
  return columns.filter((col) => {
    const colId =
      ('id' in col && col.id) ||
      ('accessorKey' in col && String(col.accessorKey)) ||
      ''
    if (!colId || colId === '_actions' || colId === '_access') return false
    if ('type' in col && col.type === 'actions') return false
    if (
      respectColumnVisibility &&
      colId in columnVisibility &&
      !columnVisibility[colId]
    )
      return false
    return true
  })
}

export function downloadFile(
  content: ArrayBuffer | string,
  filename: string,
  mimeType: string
): void {
  const blob =
    content instanceof ArrayBuffer
      ? new Blob([content], { type: mimeType })
      : new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  // Defer cleanup to a later task. Chrome processes the blob-URL download
  // asynchronously after click(); revoking the object URL (or detaching the
  // anchor) synchronously drops the `download` filename, so Chrome falls back
  // to naming the file after the blob UUID with no extension. Deferring lets the
  // download register with the intended name. Safari/DuckDuckGo already handle
  // this synchronously, so they were unaffected either way.
  setTimeout(() => {
    anchor.remove()
    URL.revokeObjectURL(url)
  }, 0)
}

export function getExportHeaders(
  columns: DataTableColumn<any, any>[],
  columnVisibility: Record<string, boolean>,
  respectColumnVisibility: boolean
): string[] {
  return selectExportColumns(
    columns,
    columnVisibility,
    respectColumnVisibility
  ).map((col) => {
    if ('title' in col && typeof col.title === 'string') return col.title
    if ('accessorKey' in col) return String(col.accessorKey)
    if ('id' in col && col.id) return col.id
    return 'Column'
  })
}

export function getExportRows(
  data: Record<string, unknown>[],
  columns: DataTableColumn<any, any>[],
  columnVisibility: Record<string, boolean>,
  respectColumnVisibility: boolean
): (string | number | boolean | null)[][] {
  const exportColumns = selectExportColumns(
    columns,
    columnVisibility,
    respectColumnVisibility
  )
  return data.map((row) =>
    exportColumns.map((col) => {
      const accessorKey =
        ('accessorKey' in col && String(col.accessorKey)) ||
        ('id' in col && col.id) ||
        ''
      const rawValue = row[accessorKey]
      if ('exportValue' in col && typeof col.exportValue === 'function') {
        return col.exportValue(rawValue, row)
      }
      return (rawValue as string | number | boolean | null) ?? null
    })
  )
}

export { guardFormula } from '../../../../../csv-formula'
