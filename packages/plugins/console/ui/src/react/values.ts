/** Presentation of stored values: display follows the active language, dates the browser's time zone. */

/** A stored instant; SQLite-style values without a zone are UTC. */
function instant(value: unknown): Date | undefined {
  if (typeof value !== 'string') return undefined
  const zoneless = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)
  const date = new Date(zoneless ? value.replace(' ', 'T') + 'Z' : value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** Text of a number or datetime; `undefined` leaves every other value to the caller. */
export function formatScalar(value: unknown, type: string, language?: string): string | undefined {
  const locale = language === 'cs' ? 'cs-CZ' : language
  if ((type === 'int' || type === 'float') && typeof value === 'number' && Number.isFinite(value))
    return new Intl.NumberFormat(locale, { maximumFractionDigits: 20 }).format(value)
  const date = type === 'datetime' ? instant(value) : undefined
  return date && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

/** The `datetime-local` text of a stored instant, keeping any seconds and milliseconds it has. */
export function localInput(value: unknown): string {
  const date = instant(value)
  if (!date) return ''
  const pad = (part: number, size = 2) => String(part).padStart(size, '0')
  const seconds = date.getSeconds(), milliseconds = date.getMilliseconds()
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
    + (seconds || milliseconds ? ':' + pad(seconds) : '') + (milliseconds ? '.' + pad(milliseconds, 3) : '')
}

/** The value to store for an edited control. Returning to the saved time returns the saved text. */
export function storedInstant(local: string, saved: unknown): string {
  if (!local) return ''
  const time = new Date(local).getTime()
  if (typeof saved === 'string' && time === new Date(localInput(saved)).getTime()) return saved
  // The server refuses what the browser cannot represent, as it does any invalid value.
  return Number.isNaN(time) ? local : new Date(time).toISOString()
}
