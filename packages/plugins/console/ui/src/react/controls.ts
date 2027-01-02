import { createElement as h, useEffect, useRef, useState } from 'react'
import type { Translate } from '../i18n'
import { localInput, storedInstant } from './values'

export type ControlProps = { id: string; name: string; field: string; value: unknown; saved: unknown; required: boolean; invalid: boolean; t: Translate; change: (value: unknown) => void }
type InputNode = { value: string; validity: { badInput: boolean }; focus(): void }

const clearButton = (name: string, translate: Translate, clear: () => void) =>
  h('button', { className: 'wb-control', type: 'button', 'aria-label': translate('sdk:clearValue') + ': ' + name, onClick: clear }, '×')

/** Uncontrolled: a partly typed date or year must not be rewritten under the cursor. */
export function DateTimeControl({ name, field, value, saved, required, invalid, t: translate, change }: ControlProps) {
  const input = useRef<InputNode | null>(null)
  // Fixed per mount: it allows exactly the precision the value arrived with.
  const initial = useRef(localInput(value))
  // Clearing replaces the input, which also discards segments the browser holds as unfinished.
  const [cleared, setCleared] = useState(0)
  const edited = useRef(false)
  useEffect(() => { if (cleared) input.current?.focus() }, [cleared])
  const step = initial.current.length > 19 ? '0.001' : initial.current.length > 16 ? '1' : undefined
  return h('div', { className: 'wb-picker-control' },
    h('input', { key: cleared, className: 'wb-control', ref: input, type: 'datetime-local', step, 'data-field': field, 'aria-label': name, 'aria-invalid': invalid, defaultValue: cleared ? '' : initial.current,
      onChange: (event: { target: InputNode }) => { edited.current = true; if (!event.target.validity.badInput) change(storedInstant(event.target.value, saved)) },
      // Removing the last segment leaves the value '', so there is no further change event.
      onKeyUp: (event: { currentTarget: InputNode }) => { if (edited.current && !event.currentTarget.value && !event.currentTarget.validity.badInput) change('') } }),
    !required && !!value && clearButton(name, translate, () => { change(''); setCleared(count => count + 1) }))
}

/** An unset optional value is indeterminate, not "No", and can be restored. */
export function BooleanControl({ id, name, value, required, invalid, t: translate, change }: ControlProps) {
  const input = useRef<{ indeterminate: boolean; focus(): void } | null>(null)
  const unset = value === null || value === undefined || value === ''
  return h('div', { className: 'wb-check' },
    h('input', { id, type: 'checkbox', 'aria-label': name, 'aria-invalid': invalid, checked: value === true || value === 1,
      ref: (node: { indeterminate: boolean; focus(): void } | null) => { input.current = node; if (node) node.indeterminate = unset && !required },
      onChange: (event: { target: { checked: boolean } }) => change(event.target.checked) }),
    !required && !unset && clearButton(name, translate, () => { change(null); input.current!.focus() }))
}
