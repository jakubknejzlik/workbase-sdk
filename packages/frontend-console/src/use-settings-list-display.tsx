import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DisplayMenu } from '../../console-generated/src/display-menu'
import { useListPreferences } from '../../console-generated/src/use-list-preferences'
import type { ListDisplayConfig } from '../../console-generated/src/list-preferences'

type Column = { id: string; label: string }
/**
 * Presentation-only column visibility, order and density for settings lists.
 * Unscoped (no storage); `scopeKey` change (route/identity/org/role/read denial) resets every choice.
 */
export function useSettingsListDisplay(scopeKey: string, fixedFirst: string, optionalIds: string[]) {
  const { t } = useTranslation()
  // The scope rides along in the config identity so useListPreferences resets with it.
  const config = { columns: [fixedFirst, ...optionalIds].map(id => ({ id })), primary: fixedFirst, compact: true, scopeKey } as ListDisplayConfig
  const prefs = useListPreferences(undefined, 'settings', config)
  const [stored, setStored] = useState<{ scopeKey: string; order: string[] }>({ scopeKey, order: [] })
  // Drop (not just hide) previous scope choices so returning to an earlier scope does not restore them.
  if (stored.scopeKey !== scopeKey) setStored({ scopeKey, order: [] })
  const order = stored.scopeKey === scopeKey ? stored.order : []
  const setOrder = (next: string[]) => setStored({ scopeKey, order: next })
  const ordered = [...new Set([...order, ...optionalIds])].filter(id => optionalIds.includes(id))
  const move = (id: string, direction: -1 | 1) => {
    const visible = ordered.filter(prefs.visible)
    const index = visible.indexOf(id), target = visible[index + direction]
    if (index < 0 || !target) return
    const next = [...ordered], from = next.indexOf(id), to = next.indexOf(target)
    next[from] = target; next[to] = id
    setOrder(next)
  }
  return {
    compact: prefs.compact,
    /** Fixed first column, visible optional columns in display order, then fixed trailing columns. Only filters/reorders. */
    arrange<T extends Column>(columns: T[], fixedLast: string[] = []): T[] {
      const byId = (id: string) => columns.filter(column => column.id === id)
      return [...byId(fixedFirst), ...ordered.filter(prefs.visible).flatMap(byId), ...fixedLast.flatMap(byId)]
    },
    menu<T extends Column>(columns: T[]) {
      const fixed = (id: string) => columns.filter(column => column.id === id).map(column => ({ id: column.id, label: column.label, visible: true, fixed: true }))
      const items = [...fixed(fixedFirst), ...ordered.flatMap(id => columns.filter(column => column.id === id)).map(column => ({ id: column.id, label: column.label, visible: prefs.visible(column.id) })), ...fixed('_actions')]
      return <DisplayMenu columns={items} compact={prefs.compact} labels={{ trigger: t('listDisplay'), heading: t('listDisplayHeading'), hint: t('listDisplayHint'), compact: t('listDisplayCompact'), reset: t('listDisplayReset'), moveUp: column => t('listDisplayMoveUp', { column }), moveDown: column => t('listDisplayMoveDown', { column }) }} onMove={move} onToggle={prefs.toggle} onCompact={prefs.setCompact} onReset={() => { prefs.reset(); setOrder([]) }} />
    },
  }
}
