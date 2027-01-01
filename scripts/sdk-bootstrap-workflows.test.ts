import { registerTempDir, cleanupTempDir } from './lib/test-temp-dir.mjs'
import { customerTerms, reviewDigest } from './lib/public-vocabulary'
import { partCount } from './list-v2-parts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> }
type Job = { strategy?: unknown; 'timeout-minutes'?: number; env?: Record<string, string>; 'runs-on': string; if?: string; permissions?: Record<string, string>; steps: Step[]; needs?: unknown }
type Workflow = { concurrency?: unknown; env?: Record<string, string>; on: Record<string, any>; permissions: Record<string, string>; jobs: Record<string, Job> }
let root = process.env.SDK_BOOTSTRAP_EXPORT ?? process.cwd()
let temporary: string | undefined
beforeAll(() => {
  if (!existsSync(join(root, 'scripts/export-sdk.ts'))) return
  // Run the procedure stored on the selected commit, including for the main baseline.
  const sha = process.env.SDK_BOOTSTRAP_SOURCE ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (process.env.SDK_BOOTSTRAP_SOURCE) {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'origin/main'])
    temporary = registerTempDir(mkdtempSync(join(tmpdir(), 'sdk-bootstrap-policy-')))
    root = temporary
    // Project the baseline allowlist directly: main may contain newly unclassified
    // SDK files, but those cannot introduce workflows into the exported tree.
    const show = (path: string) => execFileSync('git', ['show', `${sha}:${path}`])
    const manifest = JSON.parse(show('scripts/sdk-export-manifest.json').toString())
    for (const file of manifest.files) {
      const destination = file.destination ?? file.path
      if (!/^(?:\.github\/|README\.md$|CONTRIBUTING\.md$|SECURITY\.md$|package\.json$|scripts\/sdk-publish\.ts$)/.test(destination)) continue
      mkdirSync(dirname(join(root, destination)), { recursive: true })
      writeFileSync(join(root, destination), show(file.path))
    }
    return
  }
  const output = execFileSync('bun', ['scripts/export-sdk.ts', sha, '--allow-unmerged'], {
    cwd: process.cwd(), encoding: 'utf8', maxBuffer: 5 * 1024 * 1024,
  })
  root = /Export directory: (.+)/.exec(output)![1]
  if (!process.env.SDK_BOOTSTRAP_EXPORT) registerTempDir(root)
}, 30000)
afterAll(() => {
  if (root !== process.cwd() && !process.env.SDK_BOOTSTRAP_EXPORT) cleanupTempDir(root)
  if (temporary) cleanupTempDir(temporary)
})
function workflow(name: string): { source: string; parsed: Workflow } {
  const source = readFileSync(join(root, `.github/workflows/${name}.yml`), 'utf8')
  return { source, parsed: JSON.parse(execFileSync('bun', ['--no-install', '--eval', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'], { input: source, encoding: 'utf8' })) }
}
// The release job runs the whole gate serially, before it publishes.
const releaseCommands = ['bun install --frozen-lockfile', 'bun x --no-install playwright install --with-deps chromium', 'bun run lint', 'bun run typecheck', 'bun run check:ci-invariants', 'bun run test', 'bun run test:mcp', 'bash scripts/sdk-pack.sh', 'bun scripts/check-sdk-boundary.ts', 'bun scripts/scan-sdk-public.ts']

const diagnosticUploadName = 'Upload List v2 acceptance evidence'
const diagnosticUploadAction = 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'
const diagnosticUpload: Step = {
  name: diagnosticUploadName,
  if: 'always()',
  uses: diagnosticUploadAction,
  with: {
    name: 'list-v2-acceptance-${{ github.run_attempt }}',
    path: '${{ runner.temp }}/list-v2-acceptance/',
    'retention-days': 14,
    'if-no-files-found': 'warn',
  },
}
// No attempt number: a re-run of failed jobs replaces only its own part.
const partUpload = (name: string, artifact: string, directory: string): Step => ({
  ...diagnosticUpload, name,
  with: { ...diagnosticUpload.with, name: artifact, path: `\${{ runner.temp }}/${directory}/`, overwrite: true },
})
const partsDownloadAction = 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093'
const optInIf = "github.event_name == 'workflow_dispatch' && inputs.application_access"
const appAccessRun: Step = {
  name: 'Application access browser run (opt-in)',
  if: optInIf,
  run: 'bun run console:build\nbun x --no-install playwright test --config packages/frontend-console/playwright.application-access.config.ts\n',
  env: { WB178_OUTPUT: '${{ runner.temp }}/application-access-report/test-results/application-access', WB178_SCREENSHOTS: '${{ runner.temp }}/application-access-report/screenshots', WORKBASE_PRIVATE_TERMS: '${{ secrets.WORKBASE_PRIVATE_TERMS }}' },
}
const appAccessCompactRun: Step = {
  name: 'Application access compact browser run (opt-in)',
  if: `always() && ${optInIf}`,
  run: 'mkdir -p "$WB_COMPACT_OUTPUT"\nbun x --no-install playwright test --config packages/frontend-console/playwright.application-access-compact.config.ts\n',
  env: { WB_COMPACT_OUTPUT: '${{ runner.temp }}/application-access-report/wb-compact-output', WB178_OUTPUT: '${{ runner.temp }}/application-access-report/test-results/application-access-compact' },
}
const appAccessUpload: Step = {
  name: 'Upload Application access report (opt-in)',
  if: `always() && ${optInIf}`,
  uses: diagnosticUploadAction,
  with: {
    name: 'application-access-report-${{ github.run_attempt }}',
    path: '${{ runner.temp }}/application-access-report/',
    'retention-days': 14,
    'if-no-files-found': 'error',
  },
}
const optInSteps = [appAccessRun, appAccessCompactRun, appAccessUpload]
const mergeName = 'Merge List v2 evidence and verify that every test ran once'
const mergeStep: Step = {
  name: mergeName,
  if: 'always()',
  run: 'bun scripts/merge-list-v2-evidence.ts "${{ runner.temp }}/list-v2-parts" "${{ runner.temp }}/list-v2-acceptance"',
}
const d1CheckStep: Step = {
  name: 'D1 rows-read perf check (per-operation metrics + deliberate regressions)',
  run: 'set -o pipefail\nbun run test:perf 2>&1 | tee "$RUNNER_TEMP/perf.log"\nbun scripts/perf-report.ts "$RUNNER_TEMP/perf-report.json" < "$RUNNER_TEMP/perf.log"\n',
}
const d1Upload: Step = {
  name: 'Upload D1 rows-read report',
  if: 'always()',
  uses: diagnosticUploadAction,
  with: {
    name: 'd1-rows-read-${{ github.run_attempt }}',
    path: '${{ runner.temp }}/perf-report.json\n${{ runner.temp }}/perf.log\n',
    'retention-days': 14,
    'if-no-files-found': 'warn',
  },
}
const privateTermsCommands = ['bun run check:ci-invariants', 'bun run test', 'bash scripts/sdk-pack.sh', 'bun scripts/check-sdk-boundary.ts', 'bun scripts/scan-sdk-public.ts', 'bun scripts/smoke-mcp-template.ts --directory dist-sdk']
const privateEnv = { WORKBASE_PRIVATE_TERMS: '${{ secrets.WORKBASE_PRIVATE_TERMS }}' }
const setupCommands = ['bun install --frozen-lockfile', 'bun x --no-install playwright install --with-deps chromium']
const sequence = (count: number) => Array.from({ length: count }, (_, index) => index + 1)
const mcpShards = 3
/** Every suite of the CI gate, exactly: a job, a step, a shard or a credential cannot be added or dropped unnoticed. */
const ciJobs: Record<string, { strategy?: unknown; steps: Step[] }> = {
  quality: { steps: [
    { run: 'bun run lint' }, { run: 'bun run typecheck' },
    ...['bun run check:ci-invariants', 'bash scripts/sdk-pack.sh', 'bun scripts/check-sdk-boundary.ts', 'bun scripts/scan-sdk-public.ts'].map(run => ({ run, env: privateEnv })),
    { name: 'List v2 overflow hint and shared parity', run: 'bun run console:build && bun run test:list-v2-extras', env: { LIST_V2_OUTPUT: '${{ runner.temp }}/list-v2-extras', ...privateEnv } },
    partUpload('Upload List v2 extras', 'list-v2-extras', 'list-v2-extras'),
    { name: 'List import instrumented budget', run: 'bun run test:list-import-budget', env: { LIST_V2_OUTPUT: '${{ runner.temp }}/list-import-budget' } },
    d1CheckStep, d1Upload,
    // Last, and only for workflow_dispatch with the input.
    ...optInSteps,
  ] },
  unit: { strategy: { 'fail-fast': false, matrix: { suite: ['core', 'rest'] } }, steps: [{ run: 'bun run test:unit-${{ matrix.suite }}', env: privateEnv }] },
  mcp: { strategy: { 'fail-fast': false, matrix: { shard: sequence(mcpShards) } }, steps: [{ run: `bun run test:mcp --shard=\${{ matrix.shard }}/${mcpShards}` }] },
  'list-v2': { strategy: { 'fail-fast': false, matrix: { part: sequence(partCount) } }, steps: [
    { name: 'List v2 runtime diagnostics', run: `fc-list | sort\nnode --input-type=module -e 'import { chromium } from "playwright"; const browser = await chromium.launch(); console.log("Chromium " + browser.version()); await browser.close()'\n` },
    { name: 'List v2 acceptance', run: 'bun run console:build && bun run test:list-v2-part ${{ matrix.part }}', env: { LIST_V2_OUTPUT: '${{ runner.temp }}/list-v2-acceptance', ...privateEnv } },
    partUpload('Upload List v2 part', 'list-v2-part-${{ matrix.part }}', 'list-v2-acceptance'),
  ] },
}
/** The required result: any failed, cancelled or skipped suite fails it. Only this job may download artifacts, and only this run's List v2 parts. */
const checkSteps: Step[] = [
  { name: 'Download List v2 parts', uses: partsDownloadAction, with: { pattern: 'list-v2-*', path: '${{ runner.temp }}/list-v2-parts' } },
  mergeStep, diagnosticUpload,
  {
    name: 'Require every job to pass', if: 'always()',
    run: `echo "$NEEDS"\njq -e 'length == ${Object.keys(ciJobs).length} and all(.[]; .result == "success")' <<< "$NEEDS"\n`,
    env: { NEEDS: '${{ toJSON(needs) }}' },
  },
]
function assertCommonWorkflowPolicy({ source, parsed }: { source: string; parsed: Workflow }) {
  expect(parsed.permissions).toEqual({ contents: 'read' })
  expect(Object.keys(parsed.on)).not.toContain('pull_request_target')
  expect(source.replaceAll('${{ secrets.WORKBASE_PRIVATE_TERMS }}', '').replaceAll(diagnosticUploadAction, '').replaceAll(partsDownloadAction, '')).not.toMatch(/secrets\s*[.\[]|self-hosted|CLOUDFLARE_|git clone|instances\/|upload-artifact|download-artifact/i)
  for (const job of Object.values(parsed.jobs)) {
    expect(job['runs-on']).toBe('ubuntu-24.04')
    for (const step of job.steps) {
      if (step.uses) expect(step.uses).toMatch(/^[\w-]+\/[\w-]+@[a-f0-9]{40}$/)
      expect(step.with?.repository).toBeUndefined()
      if (privateTermsCommands.includes(step.run ?? '')) {
        expect(step.env).toEqual(privateEnv)
        expect(step.if).toBeUndefined()
      }
      for (const curl of step.run?.match(/curl[^\n]+/g) ?? []) {
        expect(curl).toMatch(/curl -fsSL --retry 5 --retry-all-errors /)
        expect(curl).toContain('/v8.24.3/')
      }
    }
  }
}
function assertSetup(steps: Step[]) {
  const download = steps.find(step => step.run?.includes('curl '))!.run!
  expect(download).toContain('9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c')
  expect(download).toContain('sha256sum -c -')
  expect(download.indexOf('sha256sum -c -')).toBeLessThan(download.indexOf('tar -xzf'))
}
function assertReleaseGate(document: { source: string; parsed: Workflow }) {
  assertCommonWorkflowPolicy(document)
  for (const job of Object.values(document.parsed.jobs)) {
    expect(job.needs).toBeUndefined()
    expect(job.steps.filter(step => /(?:upload|download)-artifact/i.test(step.uses ?? ''))).toEqual([])
    assertSetup(job.steps)
    expect(job.steps.filter(step => step.run && releaseCommands.includes(step.run)).map(step => step.run)).toEqual(releaseCommands)
  }
}
function assertCiWorkflowPolicy(document: { source: string; parsed: Workflow }) {
  assertCommonWorkflowPolicy(document)
  const { source, parsed } = document
  expect(Object.keys(parsed.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch'])
  expect(parsed.on.push).toEqual({ branches: ['main'] })
  expect(parsed.on.pull_request).toEqual({ branches: ['main'] })
  expect(parsed.on.workflow_dispatch).toEqual({ inputs: { application_access: { description: 'Also run the Application access browser configs (incl. compact) after console:build', type: 'boolean', default: false } } })
  expect(source).not.toContain('id-token')
  expect(parsed.env).toBeUndefined()
  expect(parsed.concurrency).toEqual({ group: 'sdk-ci-${{ github.event.pull_request.number || github.run_id }}', 'cancel-in-progress': true })
  const { check, ...suites } = parsed.jobs
  expect(Object.keys(suites)).toEqual(Object.keys(ciJobs))
  const setup = suites.quality.steps.slice(0, 6)
  assertSetup(setup)
  expect(setup.slice(0, 3).map(step => step.uses?.split('@')[0])).toEqual(['actions/checkout', 'actions/setup-node', 'oven-sh/setup-bun'])
  expect(setup[0].with).toEqual({ 'persist-credentials': false, 'fetch-depth': 0 })
  expect(setup.slice(4)).toEqual(setupCommands.map(run => ({ run })))
  for (const step of setup) {
    expect(step.if).toBeUndefined()
    expect(step.env).toBeUndefined()
    expect(JSON.stringify(step)).not.toMatch(/secrets\s*[.\[]/i)
  }
  for (const [name, { steps, ...expected }] of Object.entries(ciJobs)) {
    const { steps: actual, 'timeout-minutes': timeout, ...job } = suites[name]
    expect(timeout).toBeGreaterThan(0)
    // Exact equality disallows conditions, permissions, env and needs on the job.
    expect(job).toEqual({ 'runs-on': 'ubuntu-24.04', ...expected })
    expect(actual).toEqual([...setup, ...steps])
  }
  const { steps, 'timeout-minutes': timeout, ...job } = check
  expect(timeout).toBeGreaterThan(0)
  expect(job).toEqual({ needs: Object.keys(ciJobs), if: 'always()', 'runs-on': 'ubuntu-24.04' })
  expect(steps).toEqual([setup[0], setup[2], ...checkSteps])
}

describe('exported public bootstrap workflow policy', () => {
  it('contains exactly the four public workflows and SDK root documentation', () => {
    expect(readdirSync(join(root, '.github')).sort()).toEqual(['pull_request_template.md', 'workflows'])
    expect(readdirSync(join(root, '.github/workflows')).sort()).toEqual(['ci.yml', 'release-prepare.yml', 'release-publish.yml', 'release.yml'])
    for (const name of ['README.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
      const content = readFileSync(join(root, name), 'utf8')
      expect(customerTerms.test(content)).toBe(false)
      // Keep the retired source-repository check without publishing its identity.
      for (const [link] of content.matchAll(/github\.com\/[\w.-]+\/workbase(?=[/.#\s]|$)/g)) {
        expect(reviewDigest(link)).not.toBe('a915f740a2e57859628b44665cc483debddb0bd06df5ecddcab473db1b778734')
      }
    }
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).repository.url).toBe('git+https://github.com/jakubknejzlik/workbase-sdk.git')
  })
  it('release uses a hosted runner, immutable actions and the full serial gate', () => {
    assertReleaseGate(workflow('release'))
  })
  it('splits the serial scripts without dropping a suite', () => {
    const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    expect(scripts.test).toBe('bun run test:unit-core && bun run test:unit-rest')
    expect(scripts['test:unit-core']).toBe('vitest run')
    expect(scripts['test:list-v2-part']).toBe('bun scripts/list-v2-parts.ts')
    expect(scripts['test:list-v2-acceptance']).toBe('bun x --no-install playwright test --config packages/frontend-console/playwright.list-v2.config.ts && bun run test:list-v2-extras')
    expect(scripts['test:list-v2-extras']).toBe('bun run test:overflow-hint && bun run test:shared-parity')
  })
  it('runs read-only CI for PRs into main, pushes to main and manual dispatch, without OIDC', () => {
    assertCiWorkflowPolicy(workflow('ci'))
  })
  it('checks, builds, packs, rehearses and publishes the same archives in one non-PR release job', () => {
    const { source, parsed } = workflow('release')
    expect(Object.keys(parsed.on).sort()).toEqual(['push', 'workflow_dispatch'])
    expect(parsed.on.push).toEqual({ tags: ['sdk-v*'] })
    expect(parsed.on.workflow_dispatch.inputs.dry_run).toMatchObject({ type: 'boolean', default: true })
    expect(parsed.on.workflow_dispatch.inputs.expected_version).toEqual({ required: true, type: 'string', description: 'Exact stable version to publish, e.g. 0.4.0' })
    expect(Object.keys(parsed.jobs)).toEqual(['release'])
    const job = parsed.jobs.release
    expect(job.if).toBe("github.event_name != 'pull_request' && github.event_name != 'pull_request_target'")
    expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
    const commands = job.steps.map(step => step.run ?? '')
    const pack = commands.indexOf('bash scripts/sdk-pack.sh'), rehearse = commands.indexOf('bun scripts/smoke-mcp-template.ts --directory dist-sdk')
    const publish = commands.findIndex(command => command.includes('bun scripts/sdk-publish.ts'))
    expect(pack).toBeGreaterThan(commands.indexOf('bun run test:mcp'))
    expect(rehearse).toBeGreaterThan(pack)
    expect(publish).toBeGreaterThan(rehearse)
    expect(commands.filter(command => command === 'bash scripts/sdk-pack.sh')).toHaveLength(1)
    expect(commands[publish]).toContain('--directory dist-sdk')
    expect(commands[publish]).toContain('--dry-run')
    expect(commands[publish]).toContain('--expect-version')
    expect(job.steps[publish].env).toEqual({ RELEASE_EVENT: '${{ github.event_name }}', RELEASE_REF: '${{ github.ref }}', RELEASE_DRY_RUN: '${{ inputs.dry_run }}', RELEASE_EXPECTED_VERSION: '${{ inputs.expected_version }}' })
    expect(commands[publish]).not.toContain('${{')
    expect(source.replaceAll('${{ secrets.WORKBASE_PRIVATE_TERMS }}', '')).not.toMatch(/PR 6|secrets\s*[.\[]|(?:NPM|NODE_AUTH)_TOKEN/)
  })
  it('pins an OIDC-capable npm CLI before publishing', () => {
    const steps = workflow('release').parsed.jobs.release.steps
    const install = steps.findIndex(step => /npm install -g npm@/.test(step.run ?? ''))
    expect(install).toBeGreaterThanOrEqual(0)
    const version = /npm install -g npm@(\d+)\.(\d+)\.(\d+)(?:\s|$)/.exec(steps[install].run!)
    expect(version).not.toBeNull()
    const [major, minor, patch] = version!.slice(1).map(Number)
    expect(major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1)))).toBe(true)
    expect(install).toBeLessThan(steps.findIndex(step => step.run?.includes('bun scripts/sdk-publish.ts')))
  })
  it.each([
    ['tag push', 'push', 'refs/tags/sdk-v0.4.0', '', ['--directory', 'dist-sdk', '--expect-version', '0.4.0', '--provenance']],
    ['default dispatch', 'workflow_dispatch', 'refs/heads/main', '', ['--directory', 'dist-sdk', '--dry-run', '--expect-version', '0.4.0']],
    ['dry-run dispatch', 'workflow_dispatch', 'refs/heads/main', 'true', ['--directory', 'dist-sdk', '--dry-run', '--expect-version', '0.4.0']],
    ['real dispatch', 'workflow_dispatch', 'refs/heads/main', 'false', ['--directory', 'dist-sdk', '--expect-version', '0.4.0', '--provenance']],
  ])('passes the correct publisher arguments for %s', (_label, event, ref, dryRun, expected) => {
    const command = workflow('release').parsed.jobs.release.steps.find(step => step.run?.includes('bun scripts/sdk-publish.ts'))!.run!
    const directory = registerTempDir(mkdtempSync(join(tmpdir(), 'sdk-release-step-')))
    try {
      const capture = join(directory, 'args')
      writeFileSync(join(directory, 'bun'), '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$SDK_PUBLISH_CAPTURE"\n', { mode: 0o755 })
      execFileSync('bash', ['-euo', 'pipefail', '-c', command], { env: { ...process.env, PATH: `${directory}:${process.env.PATH}`,
        SDK_PUBLISH_CAPTURE: capture, RELEASE_EVENT: event as string, RELEASE_REF: ref as string, RELEASE_DRY_RUN: dryRun as string,
        RELEASE_EXPECTED_VERSION: event === 'push' ? 'invalid-and-ignored' : '0.4.0' } })
      expect(readFileSync(capture, 'utf8').trim().split('\n')).toEqual(['scripts/sdk-publish.ts', ...expected])
    } finally { cleanupTempDir(directory) }
  })
  it.each([
    ['push', 'refs/tags/sdk-v0.4.0-rc.1', '0.4.0'],
    ...[undefined, '', 'v0.4.0', '0.4.0-rc.1', '0.4.0; echo unsafe'].map(version => ['workflow_dispatch', 'refs/heads/main', version]),
  ])('rejects invalid release versions before publishing (%s, %s, %s)', (event, ref, version) => {
    const command = workflow('release').parsed.jobs.release.steps.find(step => step.run?.includes('bun scripts/sdk-publish.ts'))!.run!
    for (const dryRun of ['', 'true', 'false']) {
      const env = { ...process.env, RELEASE_EVENT: event, RELEASE_REF: ref, RELEASE_DRY_RUN: dryRun, RELEASE_EXPECTED_VERSION: version }
      if (version === undefined) delete env.RELEASE_EXPECTED_VERSION
      // A shell stub records any publisher invocation without touching npm or the registry.
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', 'bun() { echo PUBLISH_CALLED; };\n' + command], { env, encoding: 'utf8' })
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain(event === 'push' ? 'Invalid SDK release tag' : 'Invalid expected SDK release version')
    }
  })
  it.skipIf(!existsSync(join(process.cwd(), 'scripts/export-sdk.ts')))('keeps the private SDK release workflow absent', () => {
    expect(existsSync(join(process.cwd(), '.github/workflows/release.yml'))).toBe(false)
  })
})

describe('patch release automation workflow policy', () => {
  const token = { GH_TOKEN: '${{ github.token }}' }
  const commands = (job: Job) => job.steps.filter(step => step.run).map(({ run, env }) => ({ run, env }))
  it('prepares on a schedule or by hand with per-job minimum permissions', () => {
    const document = workflow('release-prepare')
    assertCommonWorkflowPolicy(document)
    const { on, jobs } = document.parsed
    expect(Object.keys(on).sort()).toEqual(['schedule', 'workflow_dispatch'])
    expect(on.schedule[0].cron.split(' ')[4].split(',')).toHaveLength(2)
    expect(Object.keys(jobs)).toEqual(['dry-run', 'prepare'])
    expect(jobs['dry-run'].permissions).toEqual({ contents: 'read', issues: 'read', 'pull-requests': 'read' })
    expect(commands(jobs['dry-run'])).toEqual([{ run: 'bun scripts/release-prepare.ts --dry-run', env: token }])
    expect(jobs.prepare.if).toBe("github.ref == 'refs/heads/main' && !inputs.dry_run")
    expect(jobs.prepare.permissions).toEqual({ actions: 'write', contents: 'write', issues: 'read', 'pull-requests': 'write' })
    expect(commands(jobs.prepare)).toEqual([{ run: 'bun scripts/release-prepare.ts', env: token }])
    expect(document.source).not.toContain('id-token')
  })
  it('publishes only after CI on main and never holds the npm identity', () => {
    const document = workflow('release-publish')
    assertCommonWorkflowPolicy(document)
    const { on, jobs } = document.parsed
    expect(Object.keys(on).sort()).toEqual(['workflow_dispatch', 'workflow_run'])
    expect(on.workflow_run).toEqual({ workflows: [workflow('ci').source.match(/^name: (.+)$/m)![1]], types: ['completed'], branches: ['main'] })
    expect(Object.keys(jobs)).toEqual(['publish'])
    expect(jobs.publish.permissions).toEqual({ actions: 'write', contents: 'write', 'pull-requests': 'read' })
    expect(jobs.publish.if).toContain("github.event.workflow_run.event == 'push'")
    expect(jobs.publish.if).toContain('github.event.workflow_run.head_repository.full_name == github.repository')
    expect(commands(jobs.publish)).toEqual([{ run: 'bun scripts/release-publish.ts', env: { ...token, RELEASE_SHA: '${{ github.event.workflow_run.head_sha || inputs.sha }}' } }])
    expect(document.source).not.toContain('id-token')
  })
})

it('CI reaches the single UI validator through root invariants', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  expect(manifest.scripts['check:ci-invariants']).toContain('&& bun run check:ui')
  expect(manifest.scripts['check:ui']).toBe('bun packages/plugins/console/ui/src/cli.ts')
  expect(workflow('ci').parsed.jobs.quality.steps.some(step => step.run === 'bun run check:ci-invariants')).toBe(true)
})

it('CI checks the committed worker OpenAPI after the access lock', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const invariants = readFileSync(join(root, 'scripts/sdk-ci-invariants.ts'), 'utf8')
  expect(manifest.scripts['check:openapi']).toBe('bun scripts/check-openapi.ts')
  expect(manifest.scripts['openapi:write']).toBe('bun scripts/check-openapi.ts --write')
  expect(invariants.indexOf('await runOpenApiCli(')).toBeGreaterThan(invariants.indexOf('await runAccessCli('))
  expect(invariants).toContain("'packages/core/test/fixtures/worker-access/config.ts'")
  expect(JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8')).exports['./openapi/cli']).toBe('./src/openapi/cli.ts')
})

describe('CI diagnostic upload security regressions', () => {
  const upload = (document: Workflow) => document.jobs.check.steps.find(step => step.name === diagnosticUploadName)!
  const step = (document: Workflow, name: string) => document.jobs.quality.steps.find(s => s.name === name)!
  const access = (document: Workflow) => step(document, appAccessUpload.name!)
  const d1 = (document: Workflow) => step(document, d1Upload.name!)
  const required = (document: Workflow) => document.jobs.unit.steps.at(-1)!
  const cases: [string, (document: Workflow) => void][] = [
    ['merge check removed', document => { document.jobs.check.steps = document.jobs.check.steps.filter(step => step.name !== mergeName) }],
    ['merge check conditional', document => { document.jobs.check.steps.find(step => step.name === mergeName)!.if = 'success()' }],
    ['merge check with extra env', document => { document.jobs.check.steps.find(step => step.name === mergeName)!.env = { TOKEN: 'credential' } }],
    ['unknown upload step', document => { delete upload(document).if; upload(document).name = 'Upload other files' }],
    ['additional upload step', document => { document.jobs.check.steps.push(structuredClone(upload(document))) }],
    ['upload with a tag', document => { upload(document).uses = 'actions/upload-artifact@v4' }],
    ['upload with a branch', document => { upload(document).uses = 'actions/upload-artifact@main' }],
    ['upload with a short SHA', document => { upload(document).uses = 'actions/upload-artifact@ea165f8' }],
    ['upload with an unknown full SHA', document => { upload(document).uses = 'actions/upload-artifact@' + 'a'.repeat(40) }],
    ['upload of workspace', document => { upload(document).with!.path = '${{ github.workspace }}/test-results/' }],
    ['upload of dot', document => { upload(document).with!.path = '.' }],
    ['upload with parent traversal', document => { upload(document).with!.path = '${{ runner.temp }}/list-v2-acceptance/../../**' }],
    ['upload with a broad glob', document => { upload(document).with!.path = '${{ runner.temp }}/**' }],
    ['upload of checkout directory', document => { upload(document).with!.path = './test-results/' }],
    ['upload with an extra path', document => { upload(document).with!.path += '\n${{ runner.temp }}/other-output/' }],
    ['upload with dynamic path', document => { upload(document).with!.path = '${{ env.LIST_V2_OUTPUT }}/results.json' }],
    ['upload without retention', document => { delete upload(document).with!['retention-days'] }],
    ['upload with unbounded retention', document => { upload(document).with!['retention-days'] = 90 }],
    ['upload with dynamic retention', document => { upload(document).with!['retention-days'] = '${{ inputs.days }}' }],
    ['upload with a secret', document => { upload(document).with!.name = '${{ secrets.ARTIFACT_NAME }}' }],
    ['upload with credential env', document => { upload(document).env = { TOKEN: 'credential' } }],
    ['upload with the existing check secret', document => { upload(document).env = { WORKBASE_PRIVATE_TERMS: '${{ secrets.WORKBASE_PRIVATE_TERMS }}' } }],
    ['upload with extra permissions', document => { Object.assign(upload(document), { permissions: { contents: 'write' } }) }],
    ['upload without always', document => { delete upload(document).if }],
    ['upload with a different condition', document => { upload(document).if = 'failure()' }],
    ['upload with extra inputs', document => { upload(document).with!['include-hidden-files'] = true }],
    ['access upload with test-results path', document => { access(document).with!.path += '\npackages/frontend-console/test-results/' }],
    ['access upload outside report root', document => { access(document).with!.path = '${{ runner.temp }}/other/' }],
    ['access upload without error on empty', document => { access(document).with!['if-no-files-found'] = 'warn' }],
    ['access run missing WB178_SCREENSHOTS', document => { delete step(document, 'Application access browser run (opt-in)').env!.WB178_SCREENSHOTS }],
    ['compact run missing WB178_OUTPUT', document => { delete step(document, 'Application access compact browser run (opt-in)').env!.WB178_OUTPUT }],
    ['compact run with private terms', document => { step(document, 'Application access compact browser run (opt-in)').env!.WORKBASE_PRIVATE_TERMS = '${{ secrets.WORKBASE_PRIVATE_TERMS }}' }],
    ['access upload without dispatch condition', document => { access(document).if = 'always()' }],
    ['second diagnostic upload', document => { document.jobs.quality.steps.push(structuredClone(access(document))) }],
    ['D1 report upload with a changed path', document => { d1(document).with!.path = '${{ runner.temp }}/**' }],
    ['D1 report upload with an extra input', document => { d1(document).with!['include-hidden-files'] = true }],
    ['duplicate D1 report upload', document => { document.jobs.quality.steps.push(structuredClone(d1(document))) }],
    ['opt-in input default true', document => { (document.on.workflow_dispatch as any).inputs.application_access.default = true }],
    ['download artifact', document => { document.jobs.quality.steps.push({ uses: 'actions/download-artifact@' + 'a'.repeat(40) }) }],
    ['download of another run', document => { document.jobs.check.steps[2].with!['run-id'] = 1 }],
    ['download with a token', document => { document.jobs.check.steps[2].with!['github-token'] = '${{ github.token }}' }],
    ['download with a tag', document => { document.jobs.check.steps[2].uses = 'actions/download-artifact@v4' }],
    ['List v2 part removed', document => { (document.jobs['list-v2'].strategy as any).matrix.part.pop() }],
    ['self-hosted runner', document => { document.jobs.quality['runs-on'] = 'self-hosted' }],
    ['CI OIDC permission', document => { document.permissions['id-token'] = 'write' }],
    ['extra CI permission', document => { document.permissions.actions = 'write' }],
    ['extra job permission', document => { document.jobs.quality.permissions = { contents: 'write' } }],
    ['workflow credential env', document => { document.env = { TOKEN: 'credential' } }],
    ['job credential env', document => { document.jobs.quality.env = { TOKEN: 'credential' } }],
    ['check step credential env', document => { document.jobs.quality.steps[0].env = { TOKEN: 'credential' } }],
    ['other action using the existing check secret', document => { document.jobs.quality.steps[0].with!.token = '${{ secrets.WORKBASE_PRIVATE_TERMS }}' }],
    ['extra command using the existing check secret', document => { document.jobs.quality.steps.push({ run: 'echo ${{ secrets.WORKBASE_PRIVATE_TERMS }}' }) }],
    ['required check condition', document => { required(document).if = 'always()' }],
    ['other step condition', document => { document.jobs.quality.steps[0].if = 'always()' }],
    ['check without a suite', document => { (document.jobs.check.needs as string[]).pop() }],
    ['check that runs only after success', document => { delete document.jobs.check.if }],
    ['check that accepts a skipped suite', document => { document.jobs.check.steps.at(-1)!.run = document.jobs.check.steps.at(-1)!.run!.replace('== "success"', '!= "failure"') }],
    ['main runs that cancel each other', document => { (document.concurrency as any).group = 'sdk-ci-${{ github.ref }}' }],
    ['suite removed', document => { delete document.jobs.mcp }],
    ['shard removed', document => { (document.jobs.mcp.strategy as any).matrix.shard.pop() }],
    ['suite that may fail', document => { Object.assign(document.jobs.unit, { 'continue-on-error': true }) }],
    ['suite with its own setup', document => { document.jobs.unit.steps[4].run = 'bun install' }],
    ['job condition', document => { document.jobs.quality.if = 'always()' }],
  ]
  it('accepts the exact diagnostic step in otherwise unconditional read-only CI', () => {
    expect(workflow('ci').parsed.jobs.check.steps.filter(step => step.name === diagnosticUploadName)).toHaveLength(1)
    assertCiWorkflowPolicy(workflow('ci'))
  })
  it('accepts exactly one D1 rows-read report upload, in the quality job', () => {
    const uploads = Object.entries(workflow('ci').parsed.jobs).flatMap(([job, { steps }]) => steps.filter(s => s.name === d1Upload.name).map(s => [job, s]))
    expect(uploads).toEqual([['quality', d1Upload]])
  })
  it.each(cases)('rejects %s', (_name, mutate) => {
    const parsed = structuredClone(workflow('ci').parsed)
    mutate(parsed)
    expect(() => assertCiWorkflowPolicy({ parsed, source: JSON.stringify(parsed) })).toThrow()
  })
  it('rejects the D1 report upload in the release workflow', () => {
    const parsed = structuredClone(workflow('release').parsed)
    parsed.jobs.release.steps.push(structuredClone(d1Upload))
    expect(() => assertReleaseGate({ parsed, source: JSON.stringify(parsed) })).toThrow()
  })
  it('rejects the diagnostic upload in the release workflow', () => {
    const parsed = structuredClone(workflow('release').parsed)
    parsed.jobs.release.steps.push(structuredClone(upload(workflow('ci').parsed)))
    expect(() => assertReleaseGate({ parsed, source: JSON.stringify(parsed) })).toThrow()
  })
})
