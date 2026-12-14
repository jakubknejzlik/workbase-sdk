import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DetailCards } from '../../console-generated/src/detail-layout'

const cards = ['info', 'a', 'b', 'c'].map(key => ({ key, content: <button data-card={key}>{key}</button> }))
const sections: any[] = [{ stacks: [['info', 'a'], ['b', 'c']], weights: [1.45, 1], stackedOrder: ['info', 'b', 'a', 'c'] }]
const domOrder = (root: HTMLElement) => [...root.querySelectorAll('[data-card]')].map(element => element.getAttribute('data-card'))

describe('interleaved stackedOrder', () => {
  it('keeps one DOM and Tab order in narrow and wide modes; wide keeps independent columns', async () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    for (const [px, mode] of [[300, 'narrow'], [900, 'wide']] as const) {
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
