export type DailyRows = { date: string; rowsRead: number; rowsWritten: number }
export const utcDay = (now: Date, ago: number) => new Date(now.getTime() - ago * 864e5).toISOString().slice(0, 10)

/** Classify the last complete UTC day against the median of the days before it. Today is partial: it is
 * reported separately and never classified or counted in the baseline. */
export function classifyRowsRead(rows: DailyRows[], now: Date) {
  const date = utcDay(now, 1)
  const latest = rows.find(r => r.date === date) ?? { date, rowsRead: 0, rowsWritten: 0 }
  const before = rows.filter(r => r.date < date).map(r => r.rowsRead).sort((a, b) => a - b)
  const trailingMedianRowsRead = before[Math.floor(before.length / 2)] ?? 0
  const ratio = trailingMedianRowsRead ? latest.rowsRead / trailingMedianRowsRead : null
  const level = ratio === null ? 'no-baseline' : ratio >= 3 ? 'page' : ratio >= 1.5 ? 'warn' : 'ok'
  return { latest, today: rows.find(r => r.date === utcDay(now, 0)) ?? null, trailingMedianRowsRead, ratio, level }
}
