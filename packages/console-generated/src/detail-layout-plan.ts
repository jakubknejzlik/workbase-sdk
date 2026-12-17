import type { ConsoleDetailSection } from '../../plugins/console/src/contract'

export type DetailPlanItem =
  | { kind: 'row'; keys: string[] }
  | { kind: 'stacks'; stacks: { keys: string[]; weight: number }[]; order: string[] }

/** Cards are already capability-filtered. Each available card is consumed once; unspecified cards append in original order. */
export function planDetailLayout(sections: ConsoleDetailSection[], available: string[]): DetailPlanItem[] {
  const remaining = new Set(available)
  const take = (keys: string[]) => keys.filter(key => remaining.delete(key))
  const plan: DetailPlanItem[] = []
  for (const section of sections) {
    if (section.stacks) {
      const stacks = section.stacks.map((keys, index) => ({ keys: take(keys), weight: section.weights![index] })).filter(stack => stack.keys.length)
      if (!stacks.length) continue
      const stackMajor = stacks.flatMap(stack => stack.keys)
      const order = section.stackedOrder?.filter(key => stackMajor.includes(key)) ?? []
      plan.push({ kind: 'stacks', stacks, order: order.length === stackMajor.length ? order : stackMajor })
    } else {
      const keys = take(section.row ?? ['info'])
      if (keys.length) plan.push({ kind: 'row', keys })
    }
  }
  for (const key of available) if (remaining.has(key)) plan.push({ kind: 'row', keys: [key] })
  return plan
}
