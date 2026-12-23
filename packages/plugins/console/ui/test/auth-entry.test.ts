// @vitest-environment jsdom
declare const location: { pathname: string; search: string }
declare const history: { state: unknown; replaceState(state: unknown, unused: string, url: string): void }
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

beforeEach(() => { vi.resetModules(); history.replaceState(null, '', '/') })
afterEach(() => { vi.doUnmock('../src/styles.css'); vi.unstubAllGlobals() })

test('public React entry scrubs invitation history before stylesheet evaluation and preserves the proof for AuthShell', async () => {
  const token = 'early-invitation-proof'
  history.replaceState({ original: token }, '', '/invitation?token=' + token + '&id=invite-A')
  let stylesheetState: { url: string; state: unknown } | undefined
  vi.doMock('../src/styles.css', () => {
    stylesheetState = { url: location.pathname + location.search, state: history.state }
    return {}
  })
  await import('../src/react')
  expect(stylesheetState).toEqual({ url: '/invitation', state: null })
  // Router initialization between import and mount must not retain history state.
  history.replaceState({ router: '/invitation' }, '', '/invitation')
  const { entry } = await import('../src/react/auth-entry')
  expect(entry()).toMatchObject({ path: '/invitation', token, id: 'invite-A' })
  expect(history.state).toBeNull()
  expect(entry().token).toBeUndefined()
})

test('CSS-first static host imports scrub invitation history before rendering and hand off the proof once', async () => {
  const token = 'css-first-invitation-proof', id = 'invite-CSS'
  const url = '/invitation?token=' + token + '&id=' + id
  history.replaceState({ original: url }, '', url)
  let stylesheetState: { url: string; state: unknown } | undefined
  vi.doMock('../src/styles.css', () => {
    stylesheetState = { url: location.pathname + location.search, state: history.state }
    return {}
  })
  // The host fixture statically imports CSS before /react and never renders.
  await import('./fixtures/auth-entry-css-first')
  expect(stylesheetState).toEqual({ url, state: { original: url } })
  expect(location.pathname + location.search).toBe('/invitation')
  expect(history.state).toBeNull()
  const { entry } = await import('../src/react/auth-entry')
  expect(entry()).toMatchObject({ path: '/invitation', token, id })
  expect(entry()).toMatchObject({ path: '/invitation', token: undefined, id: undefined })
})

test('import leaves ordinary host routes and their history state untouched', async () => {
  history.replaceState({ host: true }, '', '/workers?search=blue')
  const { entry } = await import('../src/react/auth-entry')
  expect(location.pathname + location.search).toBe('/workers?search=blue')
  expect(history.state).toEqual({ host: true })
  expect(entry()).toMatchObject({ path: '/workers' })
  expect(location.search).toBe('?search=blue')
})

test('a newer invitation supersedes the captured boot entry without replaying its proof', async () => {
  history.replaceState(null, '', '/invitation?token=first')
  const { entry } = await import('../src/react/auth-entry')
  history.replaceState(null, '', '/invitation?token=second&id=invite-B')
  expect(entry()).toMatchObject({ path: '/invitation', token: 'second', id: 'invite-B' })
  expect(location.search).toBe('')
  expect(entry().token).toBeUndefined()
})

test('import is inert without a browser window', async () => {
  history.replaceState({ server: true }, '', '/invitation?token=untouched')
  vi.stubGlobal('window', undefined)
  await import('../src/react/auth-entry')
  expect(location.search).toBe('?token=untouched')
  expect(history.state).toEqual({ server: true })
})
