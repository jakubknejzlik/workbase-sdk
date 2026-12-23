import i18next from 'i18next'
import { expect, it } from 'vitest'
import { localeResources } from '../src/locale-resources'
it.each([[1, 'záznam'], [2, 'záznamy'], [4, 'záznamy'], [5, 'záznamů'], [0, 'záznamů'], [11, 'záznamů']] as const)('B7 Czech authorized count %i has correct plural', async (count, noun) => {
  const i18n = i18next.createInstance(); await i18n.init({ lng: 'cs', resources: localeResources })
  expect(i18n.t('listExportTitle')).toBe('Export aktuálního přehledu')
  expect(i18n.t('listExportDescription', { count, entity: 'Pracovníci' })).toBe(`${count} ${noun} (Pracovníci) podle aktuálních filtrů a řazení. Zahrne zobrazené sloupce a celé ID.`)
})
it.each([1, 2, 453])('B7 English authorized count %i is interpolated with the entity', async count => {
  const i18n = i18next.createInstance(); await i18n.init({ lng: 'en', resources: localeResources })
  expect(i18n.t('listExportTitle')).toBe('Export current view')
  expect(i18n.t('listExportDescription', { count, entity: 'Workers' })).toBe(`${count} ${count === 1 ? 'record' : 'records'} (Workers) with current filters and sort. Includes visible columns and full ID.`)
})
