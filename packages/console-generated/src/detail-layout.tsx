import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ConsoleDetailSection } from '../../plugins/console/src/contract'
import { planDetailLayout } from './detail-layout-plan'

/**
 * Card-area width (px) at which two stacks collapse into one reading-order column.
 * Chosen so the narrower stack at the most skewed allowed ratio (1:2 ⇒ 1/3 of the area minus the 24px gap)
 * stays ≥ ~200px. Reference card-area widths were not measured in this round (no rendered comparison yet).
 */
export const TWO_STACK_MIN_WIDTH = 640

/** Cards are already capability-filtered. Unspecified cards retain their original order. */
export function DetailCards({ sections, cards }: { sections?: ConsoleDetailSection[]; cards: { key: string; content: ReactNode }[] }) {
  if (!sections) return <>{cards.map(card => <Fragment key={card.key}>{card.content}</Fragment>)}</>
  const contents = new Map(cards.map(card => [card.key, card.content]))
  const plan = planDetailLayout(sections, cards.map(card => card.key))
  const columns = ['grid-cols-1', 'md:grid-cols-2', 'md:grid-cols-3']
  return <>{plan.map(item => item.kind === 'stacks'
    ? <TwoStacks key={`stacks:${item.order.join(',')}`} stacks={item.stacks} order={item.order} contents={contents} />
    : <div key={item.keys.join(',')} data-detail-row="" className={`grid grid-cols-1 gap-6 items-start ${columns[item.keys.length - 1]}`}>
      {item.keys.map(key => <Fragment key={key}>{contents.get(key)}</Fragment>)}
    </div>)}</>
}

/**
 * Each card renders once, into a persistent host element that is moved between the wide
 * (independent stacks) and narrow (canonical `order`) parents, so React state is kept
 * and DOM order always equals visual order. Collapse follows the card-area width.
 */
function TwoStacks({ stacks, order, contents }: { stacks: { keys: string[]; weight: number }[]; order: string[]; contents: Map<string, ReactNode> }) {
  const root = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(false)
  const hosts = useRef(new Map<string, HTMLElement>())
  const host = (key: string) => {
    let element = hosts.current.get(key)
    if (!element) { element = document.createElement('div'); element.className = 'min-w-0'; element.dataset.detailCard = key; hosts.current.set(key, element) }
    return element
  }
  const focused = useRef<HTMLElement | null>(null)
  const mode = useRef(false)
  const split = wide && stacks.length > 1
  // Stacks are contiguous in `order`, so the wide DOM (stacks sorted by first card) equals the narrow DOM; columns are placed explicitly.
  const layout = useMemo(() => split
    ? stacks.map((stack, column) => ({ keys: stack.keys, column })).sort((a, b) => order.indexOf(a.keys[0]) - order.indexOf(b.keys[0]))
    : [{ keys: order, column: 0 }], [split, stacks, order])
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => setWide(element.clientWidth >= TWO_STACK_MIN_WIDTH)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [])
  useLayoutEffect(() => {
    const active = focused.current
    const changed = mode.current !== split
    mode.current = split
    layout.forEach(({ keys }, index) => {
      const parent = root.current?.querySelector<HTMLElement>(`[data-detail-stack="${index}"]`)
      keys.forEach((key, position) => { const element = host(key); if (parent && parent.children[position] !== element) parent.insertBefore(element, parent.children[position] ?? null) })
    })
    if (changed && active instanceof HTMLElement && document.activeElement !== active && active.isConnected && document.activeElement === document.body) active.focus({ preventScroll: true })
  })
  const template = split ? stacks.map(stack => `minmax(0, ${stack.weight}fr)`).join(' ') : 'minmax(0, 1fr)'
  return <div ref={root} onFocus={event => { focused.current = event.target as HTMLElement }} onBlur={event => { if (event.relatedTarget) focused.current = null }} data-detail-row="" data-detail-stacks={split ? 'wide' : 'narrow'} className="grid gap-6 items-start" style={{ gridTemplateColumns: template, containerType: 'inline-size' }}>
    {layout.map(({ column }, index) => <div key={`${split}:${index}`} data-detail-stack={index} className="flex min-w-0 flex-col gap-6" style={split ? { gridColumn: column + 1, gridRow: 1 } : undefined} />)}
    {order.map(key => createPortal(contents.get(key), host(key), key))}
  </div>
}
