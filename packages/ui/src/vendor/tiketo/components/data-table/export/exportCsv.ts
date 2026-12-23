import { downloadFile, guardFormula } from './exportUtils'

export function generateCsv(
  headers: string[],
  rows: (string | number | boolean | null)[][],
  filename: string
): void {
  const escapeCell = (value: string | number | boolean | null): string => {
    if (value === null || value === undefined) return ''
    const str = String(guardFormula(value))
    if (
      str.includes(',') ||
      str.includes('"') ||
      str.includes('\n') ||
      str.includes('\r')
    ) {
      return `"${str.replace(/"/g, '""')}"`
    }
    return str
  }

  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((row) => row.map(escapeCell).join(',')),
  ]

  // BOM prefix for Excel UTF-8 compatibility
  const csv = '\uFEFF' + lines.join('\r\n')
  downloadFile(csv, filename, 'text/csv;charset=utf-8')
}
