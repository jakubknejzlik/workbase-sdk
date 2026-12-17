declare const window: unknown
declare const location: { pathname: string; search: string }
declare const history: { replaceState(state: unknown, unused: string, url: string): void }

export type Entry = { key: string; path: string; token?: string; id?: string }
function readEntry(): Entry {
  const path = location.pathname, key = crypto.randomUUID()
  if (path !== '/invitation') return { path, key }
  const query = new URLSearchParams(location.search), token = query.get('token') ?? undefined, id = query.get('id') ?? undefined
  // Never retain history.state: routers may have copied the original URL into it.
  history.replaceState(null, '', '/invitation')
  return { path, key, token, id: id && /^[A-Za-z0-9_-]+$/.test(id) ? id : undefined }
}

// Registering a stylesheet can prepare subresource requests before React renders.
// Keep the reserved invitation entry in memory and scrub before importing styles.
let initialEntry = typeof window !== 'undefined' && location.pathname === '/invitation' && location.search ? readEntry() : undefined
export function entry(): Entry {
  const initial = initialEntry
  initialEntry = undefined
  if (initial && location.pathname === '/invitation' && !location.search) {
    history.replaceState(null, '', '/invitation')
    return initial
  }
  return readEntry()
}
