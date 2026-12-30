import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
test('full pack requires the live Worker/D1 browser proof and both workflows install pinned Chromium', () => {
  const pack = readFileSync('scripts/sdk-pack.sh', 'utf8')
  const config = 'packages/plugins/console/ui/test/browser/vitest.config.ts'
  expect(pack.indexOf(config)).toBeGreaterThan(pack.lastIndexOf('if [[ "$pack_only" == false ]]'))
  expect(pack.indexOf(config)).toBeLessThan(pack.indexOf('bun "$root/scripts/sdk-smoke.ts"'))
  for (const workflow of ['ci', 'release']) {
    const source = readFileSync('.github/workflows/' + workflow + '.yml', 'utf8')
    const parsed = execFileSync('bun', ['--no-install', '--eval', 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.stdin.text())))'], { input: source, encoding: 'utf8' })
    const { jobs } = JSON.parse(parsed) as { jobs: Record<string, { steps: { run?: string }[] }> }
    const packing = Object.values(jobs).map(job => job.steps.map(step => step.run)).filter(runs => runs.includes('bash scripts/sdk-pack.sh'))
    expect(packing).toHaveLength(1)
    const [runs] = packing, install = runs.indexOf('bun x --no-install playwright install --with-deps chromium')
    expect(runs).toContain('bun install --frozen-lockfile')
    expect(install).toBeGreaterThan(runs.indexOf('bun install --frozen-lockfile'))
    expect(install).toBeLessThan(runs.indexOf('bash scripts/sdk-pack.sh'))
  }
  const browser = readFileSync('packages/plugins/console/ui/test/browser/acceptance.test.ts', 'utf8')
  expect(browser).toContain('unstable_dev('); expect(browser).toContain('chromium.launch(')
  expect(browser).toContain("'/auth/sign-in/magic-link'"); expect(browser).not.toContain('Bearer ')
})
