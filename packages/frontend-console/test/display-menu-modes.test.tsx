import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { DisplayBody, DisplayMenu, type DisplayColumn } from '../../console-generated/src/display-menu'

const labels = { trigger: 'Columns', heading: 'Columns', hint: 'hint', compact: 'Compact', reset: 'Reset', moveUp: (c: string) => `Up ${c}`, moveDown: (c: string) => `Down ${c}` }
const columns: DisplayColumn[] = [{ id: 'a', label: 'Fixed', visible: true, fixed: true }, { id: 'b', label: 'Beta', visible: true }, { id: 'c', label: 'Gamma', visible: false }, { id: 'd', label: 'Delta', visible: true }]
const props = { columns, compact: false, labels, onToggle: vi.fn(), onMove: vi.fn(), onCompact: vi.fn(), onReset: vi.fn() }

it('standalone DisplayMenu moves only visible non-fixed columns, composed body also moves hidden slots', async () => {
  const user = userEvent.setup()
  const { unmount } = render(<DisplayMenu {...props} />)
  await user.click(screen.getByRole('button', { name: 'Columns' }))
  // Standalone (Settings): fixed and hidden columns cannot move; reorder set is visible && !fixed.
  expect(screen.getByRole('button', { name: 'Up Fixed' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Up Gamma' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Down Gamma' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Up Beta' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Down Beta' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Up Delta' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Down Delta' }).hasAttribute('disabled')).toBe(true)
  unmount()
  // Combined View panel: hidden slots are movable.
  render(<DisplayBody {...props} composed />)
  expect(screen.getByRole('button', { name: 'Up Fixed' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('button', { name: 'Up Gamma' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Down Gamma' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Down Beta' }).hasAttribute('disabled')).toBe(false)
  expect(screen.getByRole('button', { name: 'Down Delta' }).hasAttribute('disabled')).toBe(true)
})
