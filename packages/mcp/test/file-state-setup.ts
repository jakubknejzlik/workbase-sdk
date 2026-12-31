import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Files run in parallel, and some check that a call left nothing in the state
// root. Give every file its own directory below the run's root.
const root = resolve(process.env.WORKBASE_MCP_STATE_ROOT!)
mkdirSync(root, { recursive: true })
process.env.WORKBASE_MCP_STATE_ROOT = mkdtempSync(join(root, 'file-'))
