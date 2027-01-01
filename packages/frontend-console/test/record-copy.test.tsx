import { cleanup, render, screen } from '@testing-library/react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, expect, it } from 'vitest'
import { breadcrumbRecordLabel } from '../../console-generated/src/breadcrumbs'
import { shortRecordId } from '../../console-generated/src/labels'
import { useEntityTranslation } from '../../console-generated/src/entity-translation'
import { humanizeConsoleKey } from '../src/translation-fallback'

afterEach(cleanup)

function Description({ name }: { name: string }) {
  const { optional } = useEntityTranslation('patients')
  return <p data-testid={name}>{optional(`relationDescription_${name}`) ?? 'none'}</p>
}

it('omits a relation description the instance does not supply instead of showing its key', async () => {
  const i18n = i18next.createInstance()
  // Same missing-key handler as the console: it turns unknown keys into readable text.
  await i18n.use(initReactI18next).init({ lng: 'cs', fallbackLng: 'en', parseMissingKeyHandler: humanizeConsoleKey,
    resources: { en: { translation: { relationDescription_visits: 'English only' } }, cs: { translation: { relationDescription_jobs_patients: 'Zakázky pacienta' } } } })
  render(<I18nextProvider i18n={i18n}>{['jobs', 'visits', 'notes'].map(name => <Description key={name} name={name} />)}</I18nextProvider>)
  expect(screen.getByTestId('jobs').textContent).toBe('Zakázky pacienta')
  expect(screen.getByTestId('visits').textContent).toBe('none')
  expect(screen.getByTestId('notes').textContent).toBe('none')
})

it('shortens an unnamed record the same way in the breadcrumb and the heading', () => {
  const id = '7562aaaa-0000-4000-8000-00006464c3f9'
  const model = { entities: { bookings: { displayField: 'id', fields: { id: { type: 'string' } }, relations: {} } } } as any
  const caps = { entities: { bookings: { operations: ['read'], readable: ['id'], writable: [] } } } as any
  expect(breadcrumbRecordLabel(model, 'bookings', { id }, caps, 'en', key => key)).toBe(shortRecordId(id))
  expect(shortRecordId(id)).toBe('7562…3f9')
})
