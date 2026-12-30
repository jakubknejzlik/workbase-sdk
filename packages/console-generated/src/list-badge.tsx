import type { ReactNode } from 'react'
import type { ListTone } from '../../core/src/list-contract'

const tones: Record<ListTone, string> = {
  neutral: 'bg-[#edf0f6] text-[#5f6680] dark:bg-muted dark:text-foreground', positive: 'bg-[#e4f8ee] text-[#087752] dark:bg-green-950 dark:text-green-100',
  warning: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100', negative: 'bg-[#ffeaf1] text-[#ac2450] dark:bg-red-950 dark:text-red-100',
}
/** One status shape for every list: tinted pill with a dot in the text colour. */
export function ListBadge({ tone, children }: { tone: ListTone; children: ReactNode }) {
  return <span data-list-badge="" data-tone={tone} className={`inline-flex max-w-full items-center gap-[5px] rounded-[7px] px-[9px] py-[5px] text-[0.625rem] font-medium before:size-1.5 before:shrink-0 before:rounded-full before:bg-current before:content-[''] ${tones[tone]}`}>{children}</span>
}
