import { describe, expect, it } from 'vitest'
import { classifyRowsRead } from '../lib/d1-rows-read'

const now = new Date('2030-03-10T00:30:00Z')
const day = (date: string, rowsRead: number) => ({ date: `2030-03-${date}`, rowsRead, rowsWritten: 0 })
const quiet = ['02', '03', '04', '05', '06', '07', '08'].map(d => day(d, 100))

describe('classifyRowsRead', () => {
  it('flags a spike on the last complete day while today is still partial', () => {
    const result = classifyRowsRead([...quiet, day('09', 1000), day('10', 2)], now)
    expect(result).toMatchObject({ latest: { date: '2030-03-09', rowsRead: 1000 }, today: { rowsRead: 2 }, trailingMedianRowsRead: 100, ratio: 10, level: 'page' })
  })
  it('does not classify today', () => {
    expect(classifyRowsRead([...quiet, day('09', 100), day('10', 1000)], now).level).toBe('ok')
  })
  it('applies the warn threshold', () => {
    expect(classifyRowsRead([...quiet, day('09', 150)], now).level).toBe('warn')
  })
  it('treats an idle last day as zero and reports a missing baseline', () => {
    expect(classifyRowsRead(quiet.slice(0, -1), now)).toMatchObject({ latest: { date: '2030-03-09', rowsRead: 0 }, level: 'ok' })
    expect(classifyRowsRead([day('09', 100)], now).level).toBe('no-baseline')
  })
})
