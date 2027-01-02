import { randomBytes } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { getPlatformProxy } from 'wrangler'
import { readMigrationFiles } from '@workbasehq/core/infra'
import { assignLocalOwner, prepareLocalInstance, readLocalMail } from '@workbasehq/core/local'
import type { RuntimeEnv } from '@workbasehq/core'
import config from '../runtime'
import seed from '../seed'

const [command, email, ...extra] = process.argv.slice(2)
if (extra.length || !(command === 'setup' ? !email : (command === 'mail' || command === 'owner') && email)) {
  throw new Error('Usage: local:setup | local:mail <email> | local:owner <email>')
}
// A random secret for this machine only. Existing files are never changed.
if (command === 'setup' && !existsSync('.dev.vars')) {
  writeFileSync('.dev.vars', `AUTH_BASE_URL=http://127.0.0.1:9290\nBETTER_AUTH_SECRET=${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
}
// The same persisted state as `bun run dev`; remote bindings stay off.
const proxy = await getPlatformProxy<RuntimeEnv & Record<string, unknown>>({ configPath: './wrangler.jsonc', persist: { path: '.wrangler/state/v3' }, remoteBindings: false })
try {
  // A deployed STAGE from either the shell or the Worker configuration is refused.
  const env = { ...proxy.env, STAGE: [process.env.STAGE, proxy.env.STAGE].find(stage => stage && stage !== 'local') }
  const result = command === 'setup' ? await prepareLocalInstance(env, config, await readMigrationFiles('./migrations'), seed)
    : command === 'mail' ? await readLocalMail(env, email, config)
      : await assignLocalOwner(env, config, seed, email)
  console.log(JSON.stringify(result))
} finally { await proxy.dispose() }
