import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { TWO_STACK_MIN_WIDTH } from '../../console-generated/src/detail-layout'
import { DetailCards } from '../../console-generated/src/detail-layout'

const cards = ['info', 'a', 'b', 'c'].map(key => ({ key, content: <button data-card={key}>{key}</button> }))
const sections: any[] = [{ stacks: [['info', 'a'], ['b', 'c']], weights: [1.45, 1], stackedOrder: ['info', 'b', 'a', 'c'] }]
const domOrder = (root: HTMLElement) => [...root.querySelectorAll('[data-card]')].map(element => element.getAttribute('data-card'))

describe('stack spacing', () => {
  it.each([[300, 'narrow'], [1000, 'wide']] as const)('keeps a 24px column gap and a 14px stack gap at %ipx (%s)', (px, mode) => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(px)
    const heights: Record<string, number> = { info: 100.25, a: 42, b: 60.25, c: 50 }
    const bounds = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: heights[this.querySelector('[data-card]')?.getAttribute('data-card') ?? ''] ?? 0 } as DOMRect
    })
    const { container, unmount } = render(<DetailCards sections={sections} cards={cards} />)
    try {
      const grid = container.querySelector('[data-detail-stacks]') as HTMLElement
      expect(grid.getAttribute('data-detail-stacks')).toBe(mode)
      expect(grid.style.columnGap).toBe('24px')
      expect(parseFloat(grid.style.rowGap)).toBe(mode === 'wide' ? 0 : 14)
      const placements = ['info', 'a', 'b', 'c'].map(key => (container.querySelector(`[data-detail-card="${key}"]`) as HTMLElement).style.gridRow)
      // Ceil(100.25) / ceil(60.25) px cards, then 14 empty 1px rows in each independent stack.
      expect(placements).toEqual(mode === 'wide' ? ['1 / span 101', '116 / span 42', '1 / span 61', '76 / span 50'] : ['', '', '', ''])
    } finally {
      unmount()
      bounds.mockRestore()
      width.mockRestore()
    }
  })
})

describe('interleaved stackedOrder', () => {
  it('keeps one DOM and Tab order in narrow and wide modes; wide keeps independent columns', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    for (const [px, mode] of [[300, 'narrow'], [1000, 'wide']] as const) {
      width.mockReturnValue(px)
      const { container, unmount } = render(<DetailCards sections={sections} cards={cards} />)
      expect(container.querySelector('[data-detail-stacks]')?.getAttribute('data-detail-stacks')).toBe(mode)
      expect(domOrder(container)).toEqual(['info', 'b', 'a', 'c'])
      const user = userEvent.setup()
      const visited: (string | null)[] = []
      for (let i = 0; i < 4; i++) { await user.tab(); visited.push(document.activeElement?.getAttribute('data-card') ?? null) }
      expect(visited).toEqual(['info', 'b', 'a', 'c'])
      if (mode === 'wide') {
        expect(['info', 'a', 'b', 'c'].map(key => (container.querySelector(`[data-detail-card="${key}"]`) as HTMLElement).style.gridColumn)).toEqual(['1', '1', '2', '2'])
      }
      unmount()
    }
    width.mockRestore()
  })
})

describe('collapse threshold', () => {
  it('is wide at equality and narrow one pixel below', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    expect(TWO_STACK_MIN_WIDTH).toBe(904)
    for (const [px, mode] of [[TWO_STACK_MIN_WIDTH - 1, 'narrow'], [TWO_STACK_MIN_WIDTH, 'wide']] as const) {
      width.mockReturnValue(px)
      const { container, unmount } = render(<DetailCards sections={sections} cards={cards} />)
      expect(container.querySelector('[data-detail-stacks]')?.getAttribute('data-detail-stacks')).toBe(mode)
      unmount()
    }
    width.mockRestore()
  })
})

describe('resize', () => {
  it('keeps the same focused element, its state and DOM order when the width changes', async () => {
    let current = 390
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => current)
    let notify: () => void = () => {}
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { notify = callback } observe() {} disconnect() {} })
    const inputs = ['info', 'a', 'b', 'c'].map(key => ({ key, content: <input data-card={key} defaultValue="" /> }))
    const { container } = render(<DetailCards sections={sections} cards={inputs} />)
    const user = userEvent.setup()
    await user.tab(); await user.tab()
    const focused = document.activeElement as HTMLInputElement
    expect(focused.getAttribute('data-card')).toBe('b')
    await user.keyboard('typed')
    for (const px of [1440, 1280, 900, 390, 1000]) {
      current = px
      act(() => notify())
      expect(document.activeElement).toBe(focused)
      expect(focused.value).toBe('typed')
      expect(domOrder(container)).toEqual(['info', 'b', 'a', 'c'])
      expect(container.querySelector('[data-detail-stacks]')?.getAttribute('data-detail-stacks')).toBe(px >= TWO_STACK_MIN_WIDTH ? 'wide' : 'narrow')
    }
    width.mockRestore()
    vi.unstubAllGlobals()
  })
})

describe('existing fields/row sections', () => {
  const rowCards = ['info', 'a', 'b', 'c', 'd'].map(key => ({ key, content: <p data-card={key}>{key}</p> }))
  const row = (cls: string, keys: string[]) => `<div data-detail-row="" class="grid grid-cols-1 gap-6 items-start ${cls}">${keys.map(key => `<p data-card="${key}">${key}</p>`).join('')}</div>`
  it('renders byte-identical row markup, order and unspecified append', () => {
    const { container } = render(<DetailCards sections={[{ fields: 'info' }, { row: ['b', 'a'] }, { row: ['c', 'd', 'info'] }] as any} cards={rowCards} />)
    expect(container.innerHTML).toBe(row('grid-cols-1', ['info']) + row('md:grid-cols-2', ['b', 'a']) + row('md:grid-cols-2', ['c', 'd']))
  })
  it('renders three-card rows and appends unspecified cards in original order', () => {
    const { container } = render(<DetailCards sections={[{ row: ['c', 'a', 'info'] }] as any} cards={rowCards} />)
    expect(container.innerHTML).toBe(row('md:grid-cols-3', ['c', 'a', 'info']) + row('grid-cols-1', ['b']) + row('grid-cols-1', ['d']))
  })
  it('renders omitted sections as bare cards without wrappers', () => {
    const { container } = render(<DetailCards cards={rowCards} />)
    expect(container.innerHTML).toBe(rowCards.map(card => `<p data-card="${card.key}">${card.key}</p>`).join(''))
  })
})
