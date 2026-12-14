import { render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DetailCards } from '../../console-generated/src/detail-layout'

const cards = ['info', 'a', 'b', 'c'].map(key => ({ key, content: <button data-card={key}>{key}</button> }))
const sections: any[] = [{ stacks: [['info', 'a'], ['b', 'c']], weights: [1.45, 1], stackedOrder: ['b', 'c', 'info', 'a'] }]
const domOrder = (root: HTMLElement) => [...root.querySelectorAll('[data-card]')].map(element => element.getAttribute('data-card'))

describe('two-stack DOM order', () => {
  it('uses the same DOM sequence in narrow and wide modes', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')
    for (const [px, mode] of [[300, 'narrow'], [900, 'wide']] as const) {
      width.mockReturnValue(px)
      const { container, unmount } = render(<DetailCards sections={sections} cards={cards} />)
      expect(container.querySelector('[data-detail-stacks]')?.getAttribute('data-detail-stacks')).toBe(mode)
      expect(domOrder(container)).toEqual(['b', 'c', 'info', 'a'])
      unmount()
    }
    width.mockRestore()
  })
})
