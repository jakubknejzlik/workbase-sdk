import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ConsoleDetailSection } from '../../plugins/console/src/contract'
import { planDetailLayout } from './detail-layout-plan'

/**
 * Section (card-area) `clientWidth` in px at which two stacks go side by side; wide at equality, one column below.
 * 904 per maintainer decision (static source analysis of the reference card areas; rendered check still open).
 * Measured on the section element, not the viewport.
 */
export const TWO_STACK_MIN_WIDTH = 904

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

const COLUMN_GAP = 24
const STACK_GAP = 14

/**
 * Every card renders once, as a direct child of one grid, in the canonical `order` (narrow reading order,
 * DOM order and Tab order in both modes; no CSS `order`, no reparenting, so focus/state survive resizes).
 * Wide mode places each card in its stack's column and gives it an explicit row span from its measured
 * height (1px implicit rows), so each stack flows vertically independent of the other.
 * Collapse follows the card-area width.
 */
function TwoStacks({ stacks, order, contents }: { stacks: { keys: string[]; weight: number }[]; order: string[]; contents: Map<string, ReactNode> }) {
  const root = useRef<HTMLDivElement>(null)
  const inner = useRef(new Map<string, HTMLElement>())
  const [wide, setWide] = useState(false)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const split = wide && stacks.length > 1
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      setWide(element.clientWidth >= TWO_STACK_MIN_WIDTH)
      const next: Record<string, number> = {}
      inner.current.forEach((card, key) => { next[key] = Math.ceil(card.getBoundingClientRect().height) })
      setHeights(prev => Object.keys(next).length === Object.keys(prev).length && Object.keys(next).every(key => prev[key] === next[key]) ? prev : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    inner.current.forEach(card => observer.observe(card))
    return () => observer.disconnect()
  }, [order])
  const placement = new Map<string, { column: number; start: number; span: number }>()
  stacks.forEach((stack, column) => {
    let start = 1
    for (const key of stack.keys) {
      const span = Math.max(1, heights[key] ?? 1)
      placement.set(key, { column: column + 1, start, span })
      start += span + STACK_GAP
    }
  })
  const template = split ? stacks.map(stack => `minmax(0, ${stack.weight}fr)`).join(' ') : 'minmax(0, 1fr)'
  return <div ref={root} data-detail-row="" data-detail-stacks={split ? 'wide' : 'narrow'} className="grid items-start"
    style={{ gridTemplateColumns: template, columnGap: COLUMN_GAP, rowGap: split ? 0 : STACK_GAP, gridAutoRows: split ? '1px' : undefined, containerType: 'inline-size' }}>
    {order.map(key => {
      const place = placement.get(key)
      return <div key={key} data-detail-card={key} className="min-w-0"
        style={split && place ? { gridColumn: place.column, gridRow: `${place.start} / span ${place.span}` } : undefined}>
        <div ref={element => { if (element) inner.current.set(key, element); else inner.current.delete(key) }} className="min-w-0">{contents.get(key)}</div>
      </div>
    })}
  </div>
}
