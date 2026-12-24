import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import i18next from 'i18next'
import en from '../src/locales/en.json'
import { GeneratedReadPage } from '../../console-generated/src/screens'
import type { Capabilities, Model, ReadQuery, Result } from '../../console-generated/src/read'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}))
const refs = Array.from({ length: 9 }, (_, index) => `ref${index}_id`)
const names = refs.map((_, index) => `Related name ${index}`)
const cost = (query: ReadQuery) => Object.keys(query.include ?? {}).length + (query.labels?.length ?? 0)

it.each([['without detail groups', false], ['with detail groups', true]])('9 refs over limits.relations 8 %s: every /query stays within budget and all related names render', async (_, grouped) => {
  const lookup = (index: number) => ({ displayField: 'name', fields: { id: { type: 'string' }, name: { type: 'string' } }, columns: ['name'], relations: {}, routes: { list: `/t${index}`, detail: `/t${index}/:id` } })
  const model = { instance: 'budget', revision: 1, limits: { root: 100, children: 10, relations: 8, exists: 1 }, entities: {
    jobs: { displayField: 'title', fields: { id: { type: 'string' }, title: { type: 'string' }, ...Object.fromEntries(refs.map((field, index) => [field, { type: 'ref', entity: `t${index}` }])) }, columns: ['title', ...refs],
      ...(grouped ? { detail: { groups: [{ id: 'main', label: 'Main', fields: refs }] } } : {}),
      relations: Object.fromEntries(refs.map((field, index) => [`ref${index}`, { entity: `t${index}`, field, cardinality: 'n:1' }])), routes: { list: '/jobs', detail: '/jobs/:id' } },
    ...Object.fromEntries(refs.map((_, index) => [`t${index}`, lookup(index)])) } } as unknown as Model
  const caps: Capabilities = { revision: 1, entities: { jobs: { operations: ['read'], readable: ['id', 'title', ...refs], writable: [] },
    ...Object.fromEntries(refs.map((_, index) => [`t${index}`, { operations: ['read'], readable: ['id', 'name'], writable: [], displayField: 'name' }])) } }
  const seen: ReadQuery[] = []
  const request = vi.fn(async (query: ReadQuery): Promise<Result> => {
    seen.push(query)
    expect(cost(query)).toBeLessThanOrEqual(model.limits.relations)
    if (query.entity === 'jobs') {
      const row: Record<string, any> = { id: 'job-a', title: 'Job A', ...Object.fromEntries(refs.map((field, index) => [field, `t${index}-1`])) }
      row.__labels = Object.fromEntries((query.labels ?? []).map(field => { const index = refs.indexOf(field); return [field, { status: 'ok', entity: `t${index}`, row: { id: `t${index}-1`, name: names[index] } }] }))
      return { data: [row], next_cursor: null }
    }
    const index = Number(query.entity.slice(1))
    return { data: [{ id: `t${index}-1`, name: names[index] }], next_cursor: null }
  })
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } } })
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><GeneratedReadPage model={model} caps={caps} orgId="org" entity="jobs" id="job-a" request={request} /></QueryClientProvider></I18nextProvider>)
  for (const name of names) expect(await screen.findByText(name)).toBeTruthy()
  expect(seen.find(query => query.entity === 'jobs')!.labels).toHaveLength(8)
  // C6: no refetch loop. Let any re-render settle, then count: one detail read, exactly one hydration read for the single ref over budget.
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(seen.filter(query => query.entity === 'jobs')).toHaveLength(1)
  expect(seen.filter(query => query.entity !== 'jobs').map(query => query.entity)).toEqual(['t8'])
  expect(seen.every(query => cost(query) > 0 || query.entity !== 'jobs' ? true : false)).toBe(true)
})
