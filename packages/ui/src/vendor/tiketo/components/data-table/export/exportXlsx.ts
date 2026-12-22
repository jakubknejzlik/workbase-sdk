import { downloadFile, guardFormula } from './exportUtils'

// SheetJS column widths use `wch` — a character COUNT calibrated on the width
// of the digit '0'. That under-sizes columns of wide glyphs: a 26-char ULID
// (upper-case letters + digits) renders ~1.3–1.5× wider than 26 digits, so a
// plain char count lets the id overflow into the next column (worse in Numbers,
// which honours widths loosely). Estimate a glyph-class-aware width instead —
// weight wide upper-case/symbol glyphs up and thin glyphs down — so the column
// tracks the rendered width. Approximate on purpose; the goal is "no overflow",
// not pixel-exact fit.
const NARROW_GLYPHS = " .,:;'!|iIlft()[]"
const WIDE_GLYPHS = /[A-Z@#%&]/

export function estimateTextWidth(
  value: string | number | boolean | null
): number {
  const s = String(value ?? '')
  let width = 0
  for (const ch of s) {
    if (NARROW_GLYPHS.includes(ch)) width += 0.5
    else if (WIDE_GLYPHS.test(ch)) width += 1.45
    else width += 1
  }
  return width
}

/** Per-column `wch` = widest estimated cell (header incl.) + padding, capped. */
export function computeColumnWidths(
  headers: string[],
  rows: (string | number | boolean | null)[][]
): { wch: number }[] {
  return headers.map((header, i) => {
    const est = Math.max(
      estimateTextWidth(header),
      ...rows.map((row) => estimateTextWidth(row[i])),
    )
    return { wch: Math.min(Math.ceil(est) + 2, 60) }
  })
}

export async function generateXlsx(
  headers: string[],
  rows: (string | number | boolean | null)[][],
  filename: string,
  signal?: AbortSignal
): Promise<void> {
  const XLSX = await import('xlsx')

  signal?.throwIfAborted()
  const wsData = [headers, ...rows].map(row => row.map(guardFormula))
  const ws = XLSX.utils.aoa_to_sheet(wsData)

  // Glyph-class-aware auto-fit so wide content (e.g. ULID ids) doesn't overflow.
  ws['!cols'] = computeColumnWidths(headers, rows)

  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Data')
  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })

  downloadFile(
    buffer,
    filename,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  )
}
