import { z } from 'zod'
import type { ConsoleDetailSection } from './console-contract'

const card = z.string().min(1)
const stack = z.tuple([card]).rest(card)
const weight = z.number().finite().min(0.5).max(2)

export const detailSectionsSchema = z.array(z.union([
  z.strictObject({ fields: z.literal('info') }),
  z.strictObject({ row: z.array(z.string().min(1)).min(1).max(3) }),
  z.strictObject({ stacks: z.tuple([stack]).rest(stack).refine(stacks => stacks.length === 2, 'Exactly two stacks'), weights: z.tuple([weight]).rest(weight).refine(weights => weights.length === 2, 'Exactly two weights'), stackedOrder: stack.optional() }),
]))

/** Card keys a section declares, in declaration order. */
export function sectionCards(section: ConsoleDetailSection): string[] {
  return section.stacks ? section.stacks.flat() : section.row ?? ['info']
}

/** Shared by canonical model UI and explicit Console display contributions. */
export function validateDetailLayout(entity: string, relations: Record<string, { many?: boolean }>, sections?: ConsoleDetailSection[]) {
  const seen = new Set<string>()
  for (const section of sections ?? []) {
    for (const key of sectionCards(section)) {
      if (key !== 'info' && !relations[key]?.many) throw new Error(`Unknown UI detail layout card: ${entity}.${key}`)
      if (seen.has(key)) throw new Error(`Duplicate UI detail layout card: ${entity}.${key}`)
      seen.add(key)
    }
    if (section.stackedOrder) validateStackedOrder(entity, section.stacks!, section.stackedOrder)
  }
}

function validateStackedOrder(entity: string, stacks: string[][], order: string[]) {
  const declared = stacks.flat()
  if (new Set(order).size !== order.length || order.length !== declared.length || order.some(key => !declared.includes(key))) throw new Error(`Invalid UI detail layout stackedOrder: ${entity}`)
  for (const stack of stacks) {
    const positions = stack.map(key => order.indexOf(key))
    if (positions.some((position, index) => index && position < positions[index - 1])) throw new Error(`UI detail layout stackedOrder must preserve stack order: ${entity}`)
    // One DOM sequence must serve both modes, so a stack's cards stay contiguous (stackedOrder only chooses which stack comes first).
    if (positions[positions.length - 1] - positions[0] !== stack.length - 1) throw new Error(`UI detail layout stackedOrder must keep each stack contiguous: ${entity}`)
  }
}
