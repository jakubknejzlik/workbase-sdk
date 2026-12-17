import type { ListColumn } from '../../core/src/list-contract'
import type { Model, Capabilities } from './read'
import { formatValue, recordLabel, shortRecordId } from './labels'
import { listLabelEntity, readableListField, readableListLabel } from './list-presentation'

/** Text shared by rendered cells and exports, with label authority rechecked. */
export function listCellText(model: Model, entity: string, caps: Capabilities, row: Record<string, any>, column: ListColumn, locale: string, t: (key: string, options?: any) => string, secondary = false): string | null {
  const definition = model.entities[entity], field = column.field, spec = definition.fields[field]
  const reference = !!definition.list?.relatedColumns?.[field] || spec?.type === 'ref'
  if (!readableListField(model, entity, caps, field) || secondary && reference && !readableListLabel(model, entity, caps, field)) return null
  if (reference) {
    const target = row.__labels?.[field]
    if (target?.status === 'empty' || spec?.type === 'ref' && row[field] == null) return secondary ? null : '—'
    if (target?.status !== 'ok' || target.entity !== listLabelEntity(model, entity, field) || !readableListLabel(model, entity, caps, field)) return t('unavailableRecord')
    const display = caps.entities[target.entity]?.displayField ?? model.entities[target.entity].displayField
    return !display || target.row?.[display] == null ? t('unavailableRecord') : recordLabel(model, target.entity, target.row, caps, locale, t)
  }
  if (row[field] == null) return secondary ? null : '—'
  if (!secondary && column.cell?.kind === 'identifier') return String(row[field])
  if (!secondary && column.cell?.kind === 'badge') return t(`value_${row[field]}`, { defaultValue: String(row[field]) })
  if (field === 'id') return shortRecordId(row.id)
  if (field === (caps.entities[entity]?.displayField ?? definition.displayField)) return recordLabel(model, entity, row, caps, locale, t)
  if (spec?.type === 'enum') return t(`value_${row[field]}`, { defaultValue: String(row[field]) })
  if (spec?.ui?.signedBy && readableListField(model, entity, caps, spec.ui.signedBy.field)) {
    const signed = signedNumberText(row, spec, row[field], locale)
    return signed ?? String(row[field])
  }
  return formatValue(row[field], spec, locale, t('yes'), t('no'), t('nullValue'), model.timeZone, secondary ? undefined : column.cell?.kind)
}

export function signedNumberText(row: Record<string, any>, field: import('./read').Field, value: unknown, locale: string) {
  if (!field.ui?.signedBy || row[field.ui.signedBy.field] == null || !Number.isFinite(Number(value))) return undefined
  const delta = row[field.ui.signedBy.field] === field.ui.signedBy.negativeValue ? -Math.abs(Number(value)) : Number(value)
  return new Intl.NumberFormat(locale, { signDisplay: 'always' }).format(delta)
}
