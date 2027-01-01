import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerTempDir, cleanupTempDir } from './lib/test-temp-dir.mjs'
import { nextPatch, runIn, type PullRequest, type Runner } from './lib/release-automation'
import { isPublishedPath, prepareRelease } from './release-prepare'
import { publishRelease } from './release-publish'

const source = process.cwd()
const version = (JSON.parse(readFileSync(join(source, 'packages/core/package.json'), 'utf8')) as { version: string }).version
const next = nextPatch(version), tag = `sdk-v${version}`, repository = 'example/sdk', date = '2030-01-02'
let directory: string
const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
const read = (path: string) => readFileSync(join(directory, path), 'utf8')
function commit(message: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), content)
  }
  git('add', '-A'); git('commit', '-qm', message)
  return git('rev-parse', 'HEAD')
}
beforeEach(() => {
  directory = registerTempDir(mkdtempSync(join(tmpdir(), 'sdk-release-automation-')))
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test'); git('config', 'commit.gpgsign', 'false')
  // The real version-bearing files, so a changed layout fails here and not in the scheduled run.
  const paths = ['packages/core/package.json', 'packages/plugins/package.json', 'packages/mcp/package.json', 'packages/core/src/config.ts', 'bun.lock', 'docs/sdk/release.md']
  commit('chore: base', { ...Object.fromEntries(paths.map(path => [path, readFileSync(join(source, path), 'utf8')])),
    'CHANGELOG.md': `# Changelog\n\n## Unreleased\n\n- Fix a thing.\n\n## ${version} — 2030-01-01\n\n- Earlier.\n` })
  git('tag', tag)
})
afterEach(() => cleanupTempDir(directory))
const fix = (message = 'fix: handle an empty list (#7)') => commit(message, { 'packages/core/src/fixed.ts': `export const fixed = ${JSON.stringify(message)}\n` })

type WorkflowRun = { head_branch: string; head_sha: string; status: string; conclusion: string | null; run_number: number; event: string; workflow: string }
type Stored = { message: string; parents: { sha: string }[]; tree?: string }
function fakeGitHub() {
  const state = {
    pullRequests: new Map<string, PullRequest[]>(), refs: new Map<string, string>(), commits: new Map<string, Stored>(),
    trees: [] as { path: string; content: string }[][], pulls: [] as { number: number; state: string; title: string; body: string; head: { sha: string } }[],
    runs: [] as WorkflowRun[], writes: [] as string[],
  }
  const local = () => runIn(directory)
  const runner: Runner = (command, args, input) => {
    if (command !== 'gh') return local()(command, args, input)
    const ok = (value: unknown) => ({ status: 0, stdout: JSON.stringify(value), stderr: '' })
    if (args[0] === 'workflow') {
      const workflow = args[2], ref = args[args.indexOf('--ref') + 1]
      state.writes.push(`dispatch ${args.slice(2).join(' ')}`)
      const sha = state.refs.get(`refs/heads/${ref}`) ?? state.refs.get(`refs/tags/${ref}`)!
      state.runs.push({ workflow, head_branch: ref, head_sha: sha, status: 'queued', conclusion: null, run_number: state.runs.length + 1, event: 'workflow_dispatch' })
      return ok(null)
    }
    if (args[1] === 'graphql') {
      const oid = args.find(arg => arg.startsWith('oid='))!.slice(4)
      return ok({ data: { repository: { object: { associatedPullRequests: { nodes: state.pullRequests.get(oid) ?? [] } } } } })
    }
    const url = new URL(args[1], 'http://localhost/'), path = url.pathname.replace(`/repos/${repository}/`, '')
    const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
    const body = input ? JSON.parse(input) : undefined
    if (method !== 'GET') state.writes.push(`${method} ${path}`)
    let match: RegExpExecArray | null
    if ((match = /^git\/matching-refs\/(.+)$/.exec(path))) {
      return ok([...state.refs].filter(([ref]) => ref.startsWith(`refs/${match![1]}`)).map(([ref, sha]) => ({ ref, object: { type: 'commit', sha } })))
    }
    if ((match = /^actions\/workflows\/(.+)\/runs$/.exec(path))) {
      const runs = state.runs.filter(run => run.workflow === match![1] && run.head_sha === url.searchParams.get('head_sha')
        && (!url.searchParams.has('event') || run.event === url.searchParams.get('event')))
      return ok({ total_count: runs.length, workflow_runs: runs })
    }
    if (path === 'git/trees') { state.trees.push(body.tree); return ok({ sha: `tree-${state.trees.length}` }) }
    if (path === 'git/commits') {
      const sha = String(state.commits.size + 1).repeat(40)
      state.commits.set(sha, { message: body.message, parents: body.parents.map((parent: string) => ({ sha: parent })), tree: body.tree })
      return ok({ sha })
    }
    if ((match = /^git\/commits\/(.+)$/.exec(path))) return ok(state.commits.get(match[1]))
    if (path === 'git/refs') { expect(state.refs.has(body.ref)).toBe(false); state.refs.set(body.ref, body.sha); return ok({}) }
    if ((match = /^git\/refs\/(.+)$/.exec(path))) { state.refs.set(`refs/${match[1]}`, body.sha); return ok({}) }
    if (path === 'pulls' && method === 'GET') return ok(state.pulls)
    if (path === 'pulls') {
      const pull = { number: 100 + state.pulls.length, state: 'open', title: body.title, body: body.body, head: { sha: state.refs.get(`refs/heads/${body.head}`)! } }
      state.pulls.push(pull); return ok(pull)
    }
    if ((match = /^pulls\/(\d+)$/.exec(path))) {
      const pull = state.pulls.find(item => item.number === Number(match![1]))!
      Object.assign(pull, body, { head: { sha: state.refs.get('refs/heads/release/patch')! } }); return ok(pull)
    }
    throw new Error(`Unexpected request: ${args.join(' ')}`)
  }
  return { state, runner }
}
const pullRequest = (change: Partial<PullRequest> = {}): PullRequest => ({
  number: 7, title: 'Handle an empty list', merged: true, baseRefName: 'main', headRefName: 'topic', headRefOid: 'topic-head', isCrossRepository: false, mergeCommit: null,
  labels: { nodes: [] }, closingIssuesReferences: { nodes: [] }, ...change,
})
const prepare = (runner: Runner, options: { dryRun?: boolean; offline?: boolean } = {}) => {
  const lines: string[] = []
  return { lines, outcome: () => prepareRelease({ runner, repository, date, log: line => lines.push(line), ...options }) }
}

describe('prepare the patch release PR', () => {
  it('does nothing without a change in the published packages', () => {
    commit('ci: faster', { '.github/note.yml': 'x\n', 'packages/core/test/a.test.ts': 'x\n', 'docs/sdk/other.md': 'x\n' })
    const github = fakeGitHub()
    expect(prepare(github.runner).outcome()).toEqual({ status: 'none', message: `No change in the published packages since ${tag}` })
    expect(github.state.writes).toEqual([])
  })
  it('counts shipped sources and docs, not tests', () => {
    for (const path of ['packages/ui/src/a.tsx', 'packages/mcp/templates/standalone/config.ts', 'patches/a.patch', 'docs/sdk/onboarding.md', 'bun.lock']) expect(isPublishedPath(path), path).toBe(true)
    for (const path of ['packages/core/test/a.ts', 'packages/ui/src/a.test.tsx', 'packages/frontend-console/e2e/a.ts', 'packages/test-support/src/a.ts', 'scripts/a.ts', 'docs/sdk/release.md']) expect(isPublishedPath(path), path).toBe(false)
  })
  it('opens one PR with every version value bumped and every change listed', () => {
    const sha = fix(), other = commit('ci: faster', { 'note.txt': 'x\n' })
    const github = fakeGitHub()
    github.state.pullRequests.set(sha, [pullRequest()])
    expect(prepare(github.runner).outcome().status).toBe('created')

    const files = new Map(github.state.trees[0].map(file => [file.path, file.content]))
    expect([...files.keys()].sort()).toEqual(['CHANGELOG.md', 'bun.lock', 'docs/sdk/release.md', 'packages/core/package.json', 'packages/core/src/config.ts', 'packages/mcp/package.json', 'packages/plugins/package.json'])
    for (const name of ['core', 'plugins', 'mcp']) {
      expect(JSON.parse(files.get(`packages/${name}/package.json`)!).version).toBe(next)
      expect(files.get('bun.lock')).toContain(`"name": "@workbasehq/${name}",\n      "version": "${next}"`)
    }
    expect(JSON.parse(files.get('packages/plugins/package.json')!).peerDependencies['@workbasehq/core']).toBe(next)
    expect(files.get('bun.lock')).toContain(`"@workbasehq/core": "${next}"`)
    // Only the version lines of the lockfile move; dependencies that happen to share the number stay.
    const before = read('bun.lock').split('\n'), after = files.get('bun.lock')!.split('\n')
    expect(after.filter((line, index) => line !== before[index])).toHaveLength(4)
    expect(files.get('packages/core/src/config.ts')).toContain(`CORE_VERSION = '${next}'`)
    expect(files.get('CHANGELOG.md')).toContain(`## Unreleased\n\n## ${next} — ${date}\n\n- Fix a thing.\n\n## ${version} — `)
    expect(files.get('docs/sdk/release.md')).toContain(`release tag \`sdk-v${next}\``)

    expect(github.state.pulls).toHaveLength(1)
    expect(github.state.pulls[0].title).toBe(`Release SDK ${next}`)
    for (const text of [`#7 ${sha}`, `no PR found ${other}`, 'No rendered UI file changed']) expect(github.state.pulls[0].body).toContain(text)
    expect(github.state.writes).toContain(`dispatch ci.yml --repo ${repository} --ref release/patch`)
  })
  it.each(['packages/ui/src/a.tsx', 'packages/plugins/console/ui/src/react/ref-picker.ts',
    'packages/frontend-console/src/locales/en.json', 'packages/plugins/console/ui/src/locales/cs.json'])('asks for the visual verdict when rendered UI changed in %s', path => {
    commit('fix: align', { [path]: 'export {}\n' })
    const github = fakeGitHub()
    prepare(github.runner).outcome()
    expect(github.state.pulls[0].body).toContain('Visual verdict')
  })
  it('fills an empty Unreleased section from the included changes', () => {
    git('tag', '-d', tag)
    commit('docs: empty', { 'CHANGELOG.md': `# Changelog\n\n## Unreleased\n\n## ${version} — 2030-01-01\n` })
    git('tag', tag); fix()
    const github = fakeGitHub()
    prepare(github.runner).outcome()
    expect(github.state.trees[0].find(file => file.path === 'CHANGELOG.md')!.content).toContain(`## ${next} — ${date}\n\n- fix: handle an empty list (#7)\n`)
  })
  it('a dry run prints the version, PRs and files and writes nothing', () => {
    const sha = fix(), head = git('rev-parse', 'HEAD')
    const github = fakeGitHub()
    github.state.pullRequests.set(sha, [pullRequest()])
    const dry = prepare(github.runner, { dryRun: true })
    dry.outcome()
    const output = dry.lines.join('\n')
    for (const text of [`Planned version: ${next}`, `#7 ${sha}`, '- packages/core/package.json', 'nothing was written or pushed']) expect(output).toContain(text)
    expect(github.state.writes).toEqual([])
    expect(git('rev-parse', 'HEAD')).toBe(head)
    expect(git('status', '--porcelain')).toBe('')
  })
  it('lists published changes without a fix signal as unclassified', () => {
    const title = fix('Work (#1)'), label = fix('Work (#2)'), issue = fix('Work (#3)'), plain = fix('Work (#4)'), bare = fix('fix: no PR')
    const outside = commit('ci: faster', { 'note.txt': 'x\n' })
    const github = fakeGitHub()
    github.state.pullRequests.set(title, [pullRequest({ title: 'fix(core): empty list' })])
    github.state.pullRequests.set(label, [pullRequest({ labels: { nodes: [{ name: 'bug' }] } })])
    github.state.pullRequests.set(issue, [pullRequest({ closingIssuesReferences: { nodes: [{ number: 3, title: 'Broken list', labels: { nodes: [{ name: 'bug' }] } }] } })])
    github.state.pullRequests.set(plain, [pullRequest()])
    const dry = prepare(github.runner, { dryRun: true })
    dry.outcome()
    prepare(github.runner).outcome()
    for (const text of [dry.lines.join('\n'), github.state.pulls[0].body]) {
      const section = text.split('## Unclassified changes')[1].split('## Changed files')[0]
      for (const sha of [plain, bare]) expect(section).toContain(sha)
      for (const sha of [title, label, issue, outside]) expect(section).not.toContain(sha)
      expect(section.match(/- \[ \]/g)).toHaveLength(1)
    }
    expect(dry.lines.join('\n')).toContain('does not prove a patch')
    expect(dry.lines.join('\n')).not.toContain('No breaking or feature mark found')
  })
  it('allows offline only for a dry run', () => {
    fix()
    expect(() => prepare(fakeGitHub().runner, { offline: true }).outcome()).toThrow('--offline')
  })
  it.each([
    ['a feat commit', 'feat(core): add a filter', {}],
    ['a ! commit', 'fix!: rename an export', {}],
    ['a BREAKING CHANGE footer', 'fix: rename\n\nBREAKING CHANGE: renamed', {}],
    ['a feature label', 'Work (#7)', { labels: { nodes: [{ name: 'enhancement' }] } }],
    ['a breaking label on the closed issue', 'Work (#7)', { closingIssuesReferences: { nodes: [{ number: 3, title: 'Rename', labels: { nodes: [{ name: 'breaking' }] } }] } }],
    ['a feat PR title', 'Work (#7)', { title: 'feat: add a filter' }],
  ])('refuses a patch for %s', (_label, message, change) => {
    const sha = fix(message as string)
    const github = fakeGitHub()
    github.state.pullRequests.set(sha, [pullRequest(change as Partial<PullRequest>)])
    expect(() => prepare(github.runner).outcome()).toThrow(/Refusing to continue as a patch release[\s\S]*minor or major/)
    expect(github.state.writes).toEqual([])
  })
  it.each(['- **Breaking:** renamed.', '### Added\n\n- A filter.'])('refuses a patch for the changelog mark %j', entry => {
    commit('fix: note', { 'CHANGELOG.md': `# Changelog\n\n## Unreleased\n\n${entry}\n\n## ${version} — 2030-01-01\n`, 'packages/core/src/a.ts': 'export {}\n' })
    expect(() => prepare(fakeGitHub().runner).outcome()).toThrow('CHANGELOG.md Unreleased')
  })
  it('ignores a feature mark on a change outside the published packages', () => {
    fix(); commit('feat: release automation', { 'scripts/a.ts': 'export {}\n' })
    expect(prepare(fakeGitHub().runner).outcome().status).toBe('created')
  })
  it('stops when the next tag already exists outside main', () => {
    git('checkout', '-qb', 'side'); commit('side', { 'side.txt': 'x\n' }); git('tag', `sdk-v${next}`); git('checkout', '-q', 'main')
    fix()
    const github = fakeGitHub()
    expect(() => prepare(github.runner).outcome()).toThrow(`Tag sdk-v${next} already exists`)
    expect(github.state.writes).toEqual([])
  })
  it('does not bump again while the merged version is untagged', () => {
    commit('Release', { 'packages/core/package.json': read('packages/core/package.json').replace(`"version": "${version}"`, `"version": "${next}"`) })
    const github = fakeGitHub()
    expect(prepare(github.runner).outcome().message).toContain('publish or revert that release first')
    expect(github.state.writes).toEqual([])
  })
  it('leaves an already open release PR alone on a second run and updates it when main moves', () => {
    fix()
    const github = fakeGitHub()
    prepare(github.runner).outcome()
    github.state.writes.length = 0
    expect(prepare(github.runner).outcome().status).toBe('unchanged')
    expect(github.state.writes).toEqual([])

    const sha = fix('fix: another (#8)')
    expect(prepare(github.runner).outcome().status).toBe('updated')
    expect(github.state.pulls).toHaveLength(1)
    expect(github.state.pulls[0].body).toContain(sha)
    expect(github.state.writes).toContain('PATCH git/refs/heads/release/patch')
  })
  it('does not reopen a closed release PR for the same main', () => {
    fix()
    const github = fakeGitHub()
    prepare(github.runner).outcome()
    github.state.pulls[0].state = 'closed'; github.state.writes.length = 0
    expect(prepare(github.runner).outcome().status).toBe('closed')
    expect(github.state.writes).toEqual([])
  })
  it('never overwrites manual commits on the release branch', () => {
    fix()
    const github = fakeGitHub()
    github.state.refs.set('refs/heads/release/patch', 'manual')
    github.state.commits.set('manual', { message: 'by hand', parents: [{ sha: 'x' }] })
    expect(() => prepare(github.runner).outcome()).toThrow('delete the branch')
    expect(github.state.writes).toEqual([])
  })
})

describe('publish a merged patch release', () => {
  function merged(headRefName = 'release/patch', released = next, { between = () => {}, headMessage = `Release SDK ${released}\n\nRelease-Automation: patch` } = {}) {
    const base = git('rev-parse', 'HEAD')
    between()
    const sha = commit(`Release SDK ${released}`, Object.fromEntries(['packages/core/package.json', 'packages/plugins/package.json', 'packages/mcp/package.json', 'packages/core/src/config.ts']
      .map(path => [path, read(path).replace(`"version": "${version}"`, `"version": "${released}"`).replace(`CORE_VERSION = '${version}'`, `CORE_VERSION = '${released}'`)])))
    const github = fakeGitHub()
    github.state.pullRequests.set(sha, [pullRequest({ headRefName, headRefOid: 'release-head', mergeCommit: { oid: sha } })])
    github.state.commits.set('release-head', { message: headMessage, parents: [{ sha: base }] })
    const ci = (status: string, conclusion: string | null, run_number = 1) =>
      github.state.runs.push({ workflow: 'ci.yml', head_branch: 'main', head_sha: sha, event: 'push', status, conclusion, run_number })
    const publish = () => publishRelease({ runner: github.runner, repository, sha, log: () => {} })
    return { sha, github, ci, publish }
  }
  it.each([
    ['missing', undefined, 'Push CI is missing'],
    ['queued', ['queued', null], 'Push CI is still running'],
    ['running', ['in_progress', null], 'Push CI is still running'],
    ['failed', ['completed', 'failure'], 'Push CI is red (failure)'],
    ['cancelled', ['completed', 'cancelled'], 'Push CI is red (cancelled)'],
  ] as const)('stops when the push CI is %s', (_label, run, message) => {
    const { github, ci, publish } = merged()
    if (run) ci(run[0], run[1])
    expect(publish).toThrow(message)
    expect(github.state.writes).toEqual([])
  })
  it('creates one tag and starts release.yml once', () => {
    const { sha, github, ci, publish } = merged()
    ci('completed', 'success')
    expect(publish().status).toBe('started')
    expect(github.state.refs.get(`refs/tags/sdk-v${next}`)).toBe(sha)
    expect(github.state.writes).toEqual(['POST git/refs', `dispatch release.yml --repo ${repository} --ref sdk-v${next} -f expected_version=${next} -f dry_run=false`])
    expect(publish().status).toBe('exists')
    expect(github.state.writes).toHaveLength(2)
  })
  it('starts release.yml for a tag that was created but never dispatched', () => {
    const { sha, github, ci, publish } = merged()
    ci('completed', 'success'); github.state.refs.set(`refs/tags/sdk-v${next}`, sha)
    expect(publish().status).toBe('started')
    expect(github.state.writes).toEqual([expect.stringContaining('dispatch release.yml')])
  })
  it('publishes when main moved only outside the published paths', () => {
    const { github, ci, publish } = merged('release/patch', next, { between: () => { commit('feat: tooling', { 'scripts/a.ts': 'export {}\n' }) } })
    ci('completed', 'success')
    expect(publish().status).toBe('started')
    expect(github.state.refs.has(`refs/tags/sdk-v${next}`)).toBe(true)
  })
  const stopped = ({ github, publish }: ReturnType<typeof merged>, ...messages: string[]) => {
    for (const message of messages) expect(publish).toThrow(message)
    expect(github.state.writes).toEqual([])
    expect(github.state.refs.has(`refs/tags/sdk-v${next}`)).toBe(false)
    expect(github.state.runs.filter(run => run.workflow === 'release.yml')).toEqual([])
  }
  it.each(['fix: unmarked (#8)', 'feat: add a filter (#8)'])('stops when main moved with the published change %j', message => {
    let moved = ''
    const release = merged('release/patch', next, { between: () => { moved = fix(message) } })
    release.ci('completed', 'success')
    stopped(release, 'main moved after the release was planned', `${moved} ${message}`, 'Revert the release commit')
  })
  it('stops when the release PR head has no automation marker', () => {
    const release = merged('release/patch', next, { headMessage: 'by hand' })
    release.ci('completed', 'success')
    stopped(release, 'was not made by the release automation')
  })
  it('never moves an existing tag', () => {
    const { github, ci, publish } = merged()
    ci('completed', 'success'); github.state.refs.set(`refs/tags/sdk-v${next}`, git('rev-parse', `${tag}^{commit}`))
    expect(publish).toThrow('already exists')
    expect(github.state.writes).toEqual([])
  })
  it('leaves manual releases and ordinary commits alone', () => {
    const { github, ci, publish } = merged('release/by-hand')
    ci('completed', 'success')
    expect(publish().status).toBe('skipped')
    expect(github.state.writes).toEqual([])
  })
  it('refuses a release branch merge that is not a patch bump', () => {
    const [major, minor] = version.split('.').map(Number)
    const { github, ci, publish } = merged('release/patch', `${major}.${minor + 1}.0`)
    ci('completed', 'success')
    expect(publish).toThrow('not a consistent patch bump')
    expect(github.state.writes).toEqual([])
  })
})
