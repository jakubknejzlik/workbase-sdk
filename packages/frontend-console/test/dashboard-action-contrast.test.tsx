import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(`${import.meta.dirname}/../src/styles.css`, 'utf8')

function declaration(selector: string, property: string) {
  const block = css.split('}').find(rule => rule.slice(0, rule.lastIndexOf('{')).trim() === selector)
  expect(block, `Missing rule: ${selector}`).toBeDefined()
  return block!.slice(block!.lastIndexOf('{') + 1).split(';')
    .map(value => value.trim()).find(value => value.startsWith(`${property}:`))
    ?.slice(property.length + 1).trim()
}

// These surfaces intentionally stay light even under .dark. Keep the exact
// 31883f5e declarations rather than theme-switching foreground/border roles.
// This is a declared-value regression, not a browser cascade/import test.
it.each([
  ['.dashboard-header-action[data-primary="true"]', 'background', '#000050'],
  ['.dashboard-header-action[data-primary="true"]', 'color', '#fff'],
  ['.dashboard-action-grid .dashboard-action', 'background', '#fff'],
  ['.dashboard-action-grid .dashboard-action', 'color', '#000050'],
  ['.dashboard-action-grid .dashboard-action', 'border', '1px solid #e3e3ed'],
  ['.dashboard-action-arrow', 'color', '#000050'],
])('keeps %s %s fixed in light and .dark', (selector, property, expected) => {
  expect(declaration(selector, property)).toBe(expected)
})
