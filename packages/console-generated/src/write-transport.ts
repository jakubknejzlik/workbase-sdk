export interface WriteMetadata { signal?: AbortSignal; correlationId?: string }
export type WriteRequest = (path: string, method: string, body?: unknown, key?: string, metadata?: WriteMetadata) => Promise<any>
