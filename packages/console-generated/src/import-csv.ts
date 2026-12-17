import { importHash } from './import-diagnostics'
import { guardFormula } from '../../ui/src/csv-formula'
/** Browser-only, bounded CSV reader. Source bytes never leave the browser. */
export const IMPORT_LIMITS = { bytes: 2 * 1024 * 1024, rows: 1000, columns: 100, rowBytes: 64_000 } as const
export class ImportError extends Error {
  constructor(public code: string, public line?: number, public byteOffset?: number) { super(code) }
}
export interface CsvRecord { recordNumber: number; lineStart: number; cells: string[] }
export interface CsvFile { headers: string[]; records: CsvRecord[]; delimiter: ',' | ';'; fileByteHash?: string }
export const unsafeKey = (name: string) => ['__proto__', 'prototype', 'constructor'].includes(name)
function verifyUtf8(bytes: Uint8Array) {
  let line = 1
  const invalid = (offset: number): never => { throw new ImportError('encoding', line, offset) }
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]
    if (b === 0) invalid(i)
    if (b < 0x80) { if (b === 10 || b === 13 && bytes[i + 1] !== 10) line++; i++; continue }
    const width = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0
    if (!width || i + width > bytes.length) invalid(i)
    for (let j = 1; j < width; j++) if ((bytes[i + j] & 0xc0) !== 0x80) invalid(i)
    const second = bytes[i + 1]
    if (b === 0xe0 && second < 0xa0 || b === 0xed && second >= 0xa0 || b === 0xf0 && second < 0x90 || b === 0xf4 && second > 0x8f) invalid(i)
    if (b === 0xef && second === 0xbb && bytes[i + 2] === 0xbf && i !== 0) invalid(i)
    i += width
  }
}
export function parseCsv(bytes: Uint8Array, delimiter: 'auto' | ',' | ';' = 'auto'): CsvFile {
  if (bytes.byteLength > IMPORT_LIMITS.bytes) throw new ImportError('file_limit')
  verifyUtf8(bytes)
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes) } catch { throw new ImportError('encoding') }
  if (text.includes('\0') || text.includes('\uFEFF')) throw new ImportError('encoding')
  if (delimiter !== 'auto') return parseText(text, delimiter)
  // Detect only separators outside the first logical header's quoted cells.
  const separators = new Set<',' | ';'>()
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') { if (quoted && text[i + 1] === '"') i++; else quoted = !quoted }
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && (ch === ',' || ch === ';')) separators.add(ch)
  }
  if (!separators.size) return parseText(text, ',')
  if (separators.size === 1) return parseText(text, [...separators][0])
  const candidates = ([',', ';'] as const).flatMap(separator => {
    try { return [parseText(text, separator)] } catch { return [] }
  })
  const multiple = candidates.filter(file => file.headers.length > 1)
  if (multiple.length === 1) return multiple[0]
  if (multiple.length > 1) throw new ImportError('delimiter')
  if (candidates.length) return candidates[0]
  return parseText(text, ',')
}
/** Keep parsing synchronous; the wizard also retains a digest of the exact source bytes. */
export async function parseImportFile(bytes: Uint8Array, delimiter: 'auto' | ',' | ';' = 'auto'): Promise<CsvFile> {
  const file = parseCsv(bytes, delimiter)
  return { ...file, fileByteHash: await importHash(bytes) }
}
function parseText(text: string, delimiter: ',' | ';'): CsvFile {
  const records: { cells: string[]; lineStart: number; blank: boolean }[] = []
  let cells: string[] = [], cell = '', state: 'start' | 'plain' | 'quoted' | 'closed' = 'start', line = 1, start = 1
  const finishCell = () => { cells.push(cell); cell = ''; state = 'start'; if (cells.length > IMPORT_LIMITS.columns) throw new ImportError('column_limit', start) }
  let trailingBlanks = 0, blankStart = 0
  const finishRecord = () => {
    const blank = state === 'start' && !cell && !cells.length
    // Blank physical lines may still be trailing. Count them without allocating records.
    if (blank && records.length) { if (!trailingBlanks) blankStart = start; trailingBlanks++; return }
    if (records.length && records.length - 1 + trailingBlanks + 1 > IMPORT_LIMITS.rows) throw new ImportError('row_limit', start)
    for (let offset = 0; offset < trailingBlanks; offset++) records.push({ cells: [''], lineStart: blankStart + offset, blank: true })
    trailingBlanks = 0
    finishCell(); records.push({ cells, lineStart: start, blank }); cells = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (state === 'quoted') {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else state = 'closed' }
      else { cell += ch; if (ch === '\n' || ch === '\r' && text[i + 1] !== '\n') line++ }
      continue
    }
    if (ch === delimiter) { finishCell(); continue }
    if (ch === '\r' || ch === '\n') {
      finishRecord(); if (ch === '\r' && text[i + 1] === '\n') i++
      line++; start = line; continue
    }
    if (ch === '"' && state === 'start') { state = 'quoted'; continue }
    if (ch === '"' || state === 'closed') throw new ImportError('csv_syntax', line)
    state = 'plain'; cell += ch
  }
  if (state === 'quoted') throw new ImportError('csv_syntax', line)
  if (cell || cells.length || state !== 'start') finishRecord()
  while (records.length && records.at(-1)!.blank) records.pop()
  const headers = records.shift()?.cells.map(value => value.trim().normalize('NFC')) ?? []
  if (!headers.length || headers.some(value => !value) || new Set(headers).size !== headers.length) throw new ImportError('headers', 1)
  if (headers.some(unsafeKey)) throw new ImportError('forbidden_field', 1)
  if (!records.length || records.length > IMPORT_LIMITS.rows) throw new ImportError('row_limit', records[IMPORT_LIMITS.rows]?.lineStart)
  return { headers, delimiter, records: records.map((record, index) => {
    if (!record.blank && record.cells.length !== headers.length) throw new ImportError('ragged', record.lineStart)
    return { cells: record.cells, lineStart: record.lineStart, recordNumber: index + 1 }
  }) }
}
/** Extend the export formula guard to whitespace prefixes; quote every result cell. */
export function resultCsv(headers: string[], rows: (string | number | undefined)[][]) {
  const cell = (value: string | number | undefined) => {
    const text = String(value ?? '')
    const extended = /^\s+[=+\-@]/.test(text) || /^\n/.test(text) ? "'" + text : text
    const guarded = String(guardFormula(extended))
    return `"${guarded.replaceAll('"', '""')}"`
  }
  return '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(';')).join('\r\n') + '\r\n'
}
