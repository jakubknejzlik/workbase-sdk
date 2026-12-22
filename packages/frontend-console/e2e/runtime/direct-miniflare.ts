// #404 arm B: serve the same wrangler.json fixture through Miniflare/workerd directly,
// without wrangler dev's preview proxy (ProxyWorker -> outbound -> UserWorker).
// Usage: bun direct-miniflare.ts <wrangler.json> <persist-dir> <port>
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

const [configPath, persist, port] = process.argv.slice(2)
// miniflare is wrangler's own dependency; resolve the exact copy it uses.
const wranglerDir = dirname(realpathSync(createRequire(import.meta.url).resolve('wrangler/package.json')))
const { Miniflare } = createRequire(resolve(wranglerDir, 'package.json'))('miniflare') as { Miniflare: new (options: object) => { ready: Promise<unknown>; dispose(): Promise<void> } }
const config = JSON.parse(readFileSync(configPath, 'utf8'))
// Fixed bundle path (not .wrangler/tmp/<random>) so runs are comparable.
const outdir = resolve(dirname(configPath), 'bundle')
execFileSync('bun', ['x', '--no-install', 'wrangler', 'deploy', '--dry-run', '--config', configPath, '--outdir', outdir], { stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
const { workerOptions } = unstable_getMiniflareWorkerOptions(configPath)
const miniflare = new Miniflare({
  // Miniflare 5 takes per-worker options inside workers[]; only server options stay top-level.
  workers: [{
    ...(workerOptions as object),
    name: config.name, modules: true, scriptPath: resolve(outdir, 'index.js'),
    modulesRoot: outdir,
  }],
  host: '127.0.0.1', port: Number(port), defaultPersistRoot: resolve(persist, 'v3'),
})
await miniflare.ready
console.log(`Direct Miniflare ready on 127.0.0.1:${port}`)
const stop = async () => { await miniflare.dispose(); process.exit(0) }
process.on('SIGTERM', stop); process.on('SIGINT', stop)
setInterval(() => {}, 1 << 30)
