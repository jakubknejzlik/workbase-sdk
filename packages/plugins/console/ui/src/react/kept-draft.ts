import { createContext } from 'react'
import type { RefChoice } from './ref-picker'
export type KeptDraft = { id: string; base: Record<string, unknown>; draft: Record<string, unknown>; picked: Record<string, RefChoice> }
/** Owned by the session, above the provider that a capability change replaces. Memory only. */
export type KeptDrafts = { scope?: string | null; draft?: KeptDraft }
export const KeptDraftContext = createContext<KeptDrafts | null>(null)
