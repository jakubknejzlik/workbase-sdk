import * as Radix from '@radix-ui/react-dropdown-menu'
import { useLayoutEffect, useRef, type ComponentProps } from 'react'
import { useFocusContainment } from '../focus-containment'
export * from '@radix-ui/react-dropdown-menu'
export function Root(props: ComponentProps<typeof Radix.Root>) { return <Radix.Root {...props} modal={false} /> }
export function Content({ ref, onKeyDown, onInteractOutside, onCloseAutoFocus, ...props }: ComponentProps<typeof Radix.Content>) {
  const focus = useFocusContainment(ref)
  const outside = useRef<{ focusable: boolean; trigger: HTMLElement | null } | null>(null)
  useLayoutEffect(() => {
    const node = focus.node
    if (!node) return
    outside.current = null
    const pointer = (event: PointerEvent) => {
      if (node.dataset.state === 'closed' || node.contains(event.target as Node)) { outside.current = null; return }
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex], [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls], iframe') : null
      outside.current = {
        focusable: !!target && !target.matches(':disabled') && !target.closest('[inert]') && !!target.getClientRects().length,
        trigger: node.ownerDocument.getElementById(node.getAttribute('aria-labelledby') ?? ''),
      }
    }
    node.ownerDocument.addEventListener('pointerdown', pointer, true)
    return () => node.ownerDocument.removeEventListener('pointerdown', pointer, true)
  }, [focus.node])
  return <Radix.Content {...props} ref={focus.ref} onCloseAutoFocus={event => {
    onCloseAutoFocus?.(event)
    if (!event.defaultPrevented && outside.current) {
      // Nonmodal Radix skips restoration for every outside interaction. Preserve
      // a clicked control's focus; otherwise return to this menu's trigger.
      event.preventDefault()
      if (!outside.current.focusable) outside.current.trigger?.focus()
    }
    outside.current = null
  }} onInteractOutside={event => { onInteractOutside?.(event); if (event.type === 'dismissableLayer.focusOutside') event.preventDefault() }} onKeyDown={event => { onKeyDown?.(event); if (!event.defaultPrevented) focus.onKeyDown(event) }} />
}
export function SubContent({ ref, onKeyDown, ...props }: ComponentProps<typeof Radix.SubContent>) {
  const focus = useFocusContainment(ref)
  return <Radix.SubContent {...props} ref={focus.ref} onKeyDown={event => { onKeyDown?.(event); if (!event.defaultPrevented) focus.onKeyDown(event) }} />
}
