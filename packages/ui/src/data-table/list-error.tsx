import { AlertCircle } from 'lucide-react'
import { Button } from '../components/ui/button'
/** Failed list request in the same layout as the empty state. Colours are literal reference values (#477). */
export function ListError({ label, message, description, retryLabel, onRetry }: { label: string; message: string; description?: string; retryLabel?: string; onRetry?: () => void }) {
  return <div role="alert" data-list-error="" className="flex w-full flex-col items-center justify-center px-6 py-[68px] text-center">
    <span aria-hidden="true" className="mb-[18px] flex size-14 items-center justify-center rounded-[18px] bg-[#e7fff6] text-[#0b6b54]"><AlertCircle className="size-6" strokeWidth={1.5} /></span>
    <p className="mb-3 text-lg font-normal text-[#0e1a50] dark:text-foreground">{label}</p>
    {message !== label && <p className="mb-3 max-w-[390px] text-xs leading-[1.7] text-muted-foreground">{message}</p>}
    {description && <p className="max-w-[390px] text-xs leading-[1.7] text-muted-foreground">{description}</p>}
    {onRetry && retryLabel && <Button type="button" className="mt-[22px] h-10 text-xs" onClick={onRetry}>{retryLabel}</Button>}
  </div>
}
