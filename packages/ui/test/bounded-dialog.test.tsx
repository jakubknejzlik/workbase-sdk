import { render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { FormDialog } from '../src'
import { dialogFooterSelector } from '../src/dialog/bounded-dialog'

it('bounds one scroll container without moving native forms or marked/legacy action rows', () => {
  render(<FormDialog open onOpenChange={() => {}} title="Edit" description="Record">
    <form onSubmit={event => event.preventDefault()}><input aria-label="Name" />
      <div data-slot="mutation-footer"><button type="submit">Save</button></div>
    </form>
  </FormDialog>)
  const dialog = screen.getByRole('dialog')
  expect(dialog.classList.contains('wb-bounded-dialog')).toBe(true)
  const header = dialog.querySelector(':scope > [data-slot="dialog-header"]')!
  expect(header.contains(screen.getByRole('button', { name: 'Close' }))).toBe(true)
  const body = dialog.querySelector(':scope > [data-slot="form-dialog-body"]')!
  expect(body.querySelector('form')?.contains(screen.getByText('Save'))).toBe(true)
  expect(document.activeElement).toBe(screen.getByLabelText('Name'))
  expect(body.querySelector(dialogFooterSelector)?.getAttribute('data-slot')).toBe('mutation-footer')
  const css = readFileSync('src/styles.css', 'utf8')
  const bounded = css.slice(css.indexOf('/* C6:'))
  expect(bounded).toContain('max-height: min(90dvh, 850px)')
  expect(bounded.match(/overflow-y: auto/g)).toHaveLength(1)
  expect(bounded).toContain('scroll-padding-top: calc(var(--wb-dialog-header-height, 128px) + 16px)')
  expect(bounded).toContain('scroll-padding-bottom: calc(var(--wb-dialog-footer-height, 80px) + 16px)')
  expect(bounded).toContain('touch-action: pan-y')
})

it.each([true, false])('covers legacy SDK Members action rows inside native form=%s, including late delivery content', async insideForm => {
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { height: this.dataset.slot === 'dialog-header' ? 120 : 72 } as DOMRect
  })
  const actions = <div className="flex justify-end gap-2"><button type="button">Cancel</button><button type={insideForm ? 'submit' : 'button'}>Go</button></div>
  const body = (loaded: boolean) => <FormDialog open onOpenChange={() => {}} title="Members" description="Record">{loaded ? insideForm ? <form>{actions}</form> : <div>{actions}</div> : <p>Loading</p>}</FormDialog>
  try {
    const view = render(body(false))
    const dialog = screen.getByRole('dialog')
    expect(dialog.style.getPropertyValue('--wb-dialog-header-height')).toBe('120px')
    expect(dialog.style.getPropertyValue('--wb-dialog-footer-height')).toBe('0px')
    view.rerender(body(true))
    await waitFor(() => expect(dialog.style.getPropertyValue('--wb-dialog-footer-height')).toBe('72px'))
    expect(dialog.querySelector(dialogFooterSelector)?.contains(screen.getByText('Go'))).toBe(true)
    expect(!!screen.getByText('Go').closest('form')).toBe(insideForm)
  } finally { rect.mockRestore() }
})
