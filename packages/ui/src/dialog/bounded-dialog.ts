import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'

/** Legacy SDK Members invite/role and delivery action rows have no slot marker.
 * Keep them inside their existing form/body, with identical native semantics.
 */
export const dialogFooterSelector = ':is([data-slot="mutation-footer"], .flex.justify-end.gap-2:has(> button))'

/** Actual translated/wrapped chrome sizes reserve room for keyboard focus scrolling. */
export function useBoundedDialog(ref: RefObject<HTMLDivElement | null>, open: boolean, discard: boolean) {
  const [dialog, setDialog] = useState<HTMLDivElement | null>(null)
  const attach = useCallback((node: HTMLDivElement | null) => { ref.current = node; setDialog(node) }, [ref])
  useLayoutEffect(() => {
    if (!open || !dialog) return
    const header = dialog.querySelector<HTMLElement>(':scope > [data-slot="dialog-header"]')
    const body = dialog.querySelector<HTMLElement>(':scope > [data-slot="form-dialog-body"]')
    const update = () => {
      const footer = body?.querySelector<HTMLElement>(dialogFooterSelector)
      if (footer) observer.observe(footer)
      dialog.style.setProperty('--wb-dialog-header-height', `${header?.getBoundingClientRect().height ?? 0}px`)
      dialog.style.setProperty('--wb-dialog-footer-height', `${footer?.getBoundingClientRect().height ?? 0}px`)
    }
    const observer = new ResizeObserver(update)
    const mutations = new MutationObserver(update)
    if (body) mutations.observe(body, { childList: true, subtree: true })
    update()
    if (header) observer.observe(header)
    return () => { observer.disconnect(); mutations.disconnect() }
  }, [dialog, open, discard])
  return attach
}
