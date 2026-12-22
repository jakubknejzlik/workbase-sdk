/** Treat untrusted spreadsheet strings as literals in both file formats. */
export function guardFormula(value: string | number | boolean | null) {
  return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : value
}
