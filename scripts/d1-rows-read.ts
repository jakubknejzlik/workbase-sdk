// Query Cloudflare D1 rows read per database and day (read-only GraphQL).
// CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/d1-rows-read.ts [days=7]
// The token needs Account Analytics:Read. Output has no SQL or customer data.
export {}
const account = process.env.CLOUDFLARE_ACCOUNT_ID; const token = process.env.CLOUDFLARE_API_TOKEN
if (!account || !token) { console.error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN'); process.exit(2) }
const days = Number(process.argv[2] ?? 7); const day = (d: number) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10)
const query = `query($a:String!,$s:Date!,$e:Date!){viewer{accounts(filter:{accountTag:$a}){d1AnalyticsAdaptiveGroups(limit:10000,filter:{date_geq:$s,date_leq:$e},orderBy:[date_ASC]){dimensions{date databaseId} sum{rowsRead rowsWritten}}}}}`
const res = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { a: account, s: day(days), e: day(0) } }) })
const body = await res.json() as { data?: { viewer: { accounts: { d1AnalyticsAdaptiveGroups: { dimensions: { date: string; databaseId: string }; sum: { rowsRead: number; rowsWritten: number } }[] }[] } }; errors?: { message: string }[] }
if (!res.ok || body.errors?.length || !body.data) { console.error('GraphQL error', res.status, body.errors?.map(e => e.message).join('; ')); process.exit(1) }
const byDb = new Map<string, { date: string; rowsRead: number; rowsWritten: number }[]>()
for (const g of body.data.viewer.accounts[0]?.d1AnalyticsAdaptiveGroups ?? []) byDb.set(g.dimensions.databaseId, [...byDb.get(g.dimensions.databaseId) ?? [], { date: g.dimensions.date, ...g.sum }])
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0 }
for (const [databaseId, rows] of byDb) {
  const last = rows.at(-1)!; const base = median(rows.slice(0, -1).map(r => r.rowsRead))
  const ratio = base ? last.rowsRead / base : null
  console.log(JSON.stringify({ databaseId, latest: last, trailingMedianRowsRead: base, ratio, level: ratio === null ? 'no-baseline' : ratio >= 3 ? 'page' : ratio >= 1.5 ? 'warn' : 'ok' }))
}
