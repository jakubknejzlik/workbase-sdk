import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ListViewTabs } from '../src/data-table/list-page'

const views = [{ id: 'first', label: 'First' }, { id: 'last', label: 'Last' }]
const fontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts')
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (fontsDescriptor) Object.defineProperty(document, 'fonts', fontsDescriptor)
  else Reflect.deleteProperty(document, 'fonts')
})

function environment() {
  const fonts = new EventTarget()
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  const remove = vi.spyOn(fonts, 'removeEventListener')
  let resize: () => void = () => {}
  const observe = vi.fn(), disconnect = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback }
    observe = observe
    disconnect = disconnect
  })
  // Model a 100px row and a selected tab at content x=200..250.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.textContent === 'Last' ? 200 - this.parentElement!.scrollLeft : 0
    return { left, right: left + (this.tagName === 'BUTTON' ? 50 : 100), top: 0, bottom: 30, width: 100, height: 30, x: left, y: 0, toJSON() {} }
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100)
  const computedStyle = window.getComputedStyle.bind(window)
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const style = computedStyle(element)
    if (!style.paddingLeft) style.paddingLeft = '0px'
    if (!style.paddingRight) style.paddingRight = '0px'
    return style
  })
  const mounted = render(<ListViewTabs label="Views" views={views} value="last" onChange={() => {}} />)
  const group = screen.getByRole('group', { name: 'Views' })
  expect(group.scrollLeft).toBe(150)
  return { ...mounted, group, fonts, remove, observe, disconnect, resize: () => act(resize) }
}

it('renders without FontFaceSet or ResizeObserver', () => {
  Reflect.deleteProperty(document, 'fonts')
  vi.stubGlobal('ResizeObserver', undefined)
  const { unmount } = render(<ListViewTabs label="Views" views={views} value="last" onChange={() => {}} />)
  expect(screen.getAllByRole('button')).toHaveLength(2)
  unmount()
})

it('reveals again after a programmatic clamp with no input', () => {
  const env = environment()
  env.group.scrollLeft = 80
  env.resize()
  expect(env.group.scrollLeft).toBe(150)
  env.group.scrollLeft = 70
  act(() => { env.fonts.dispatchEvent(new Event('loadingdone')) })
  expect(env.group.scrollLeft).toBe(150)
})

for (const input of ['wheel', 'pointerdown', 'touchstart', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', ' ']) {
  it(`cancels the unfocused anchor on ${JSON.stringify(input)} without snapping back`, () => {
    const env = environment()
    if (['wheel', 'pointerdown', 'touchstart'].includes(input)) fireEvent(env.group, new Event(input, { bubbles: true }))
    else fireEvent.keyDown(env.group, { key: input })
    env.group.scrollLeft = 0
    env.resize()
    act(() => { env.fonts.dispatchEvent(new Event('loadingdone')) })
    env.rerender(<ListViewTabs label="Views" views={views.map(view => ({ ...view, count: 1 }))} value="last" onChange={() => {}} />)
    expect(env.group.scrollLeft).toBe(0)
  })
}

it('handles descendant scroll keys and preserves focused tab anchoring', () => {
  const env = environment()
  fireEvent.keyDown(screen.getByText('First'), { key: 'End' })
  env.group.scrollLeft = 0
  env.resize()
  expect(env.group.scrollLeft).toBe(0)
  act(() => { screen.getByRole('button', { name: 'Last' }).focus() })
  expect(env.group.scrollLeft).toBe(150)
  fireEvent.wheel(env.group)
  env.group.scrollLeft = 80
  env.resize()
  expect(env.group.scrollLeft).toBe(150)
})

it('does not cancel for unrelated keys', () => {
  const env = environment()
  fireEvent.keyDown(env.group, { key: 'Tab' })
  env.group.scrollLeft = 80
  env.resize()
  expect(env.group.scrollLeft).toBe(150)
})

it('re-resolves replaced selected buttons and observes new children', async () => {
  const env = environment()
  const old = screen.getByRole('button', { name: 'Last' })
  const replacement = old.cloneNode(true) as HTMLElement
  await act(async () => { old.replaceWith(replacement) })
  expect(env.observe).toHaveBeenCalledWith(replacement)
  env.group.scrollLeft = 80
  env.resize()
  expect(env.group.scrollLeft).toBe(150)
  // Restore React-owned DOM before unmount.
  replacement.replaceWith(old)
})

it('removes fonts and row listeners and disconnects observers on unmount', () => {
  const env = environment()
  const removeRow = vi.spyOn(env.group, 'removeEventListener')
  env.disconnect.mockClear()
  env.unmount()
  expect(env.remove).toHaveBeenCalledWith('loadingdone', expect.any(Function))
  expect(env.disconnect).toHaveBeenCalledOnce()
  for (const event of ['wheel', 'pointerdown', 'touchstart', 'keydown']) expect(removeRow).toHaveBeenCalledWith(event, expect.any(Function))
  env.group.scrollLeft = 80
  act(() => { env.fonts.dispatchEvent(new Event('loadingdone')) })
  expect(env.group.scrollLeft).toBe(80)
})
