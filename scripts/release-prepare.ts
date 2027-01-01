#!/usr/bin/env bun
/** Opens or updates the single patch release PR. It never tags or publishes. */
import { docNames } from '../packages/mcp/src/doc-manifest'
import { api, checked, marker, nextPatch, parseVersion, pullRequestsOf, releaseBranch, releasePackages, runIn, versionAt, type PullRequest, type Runner } from './lib/release-automation'

const publishedRoots = /^(?:packages\/(?:core|plugins|mcp|ui|console-generated|frontend-console)\/|patches\/|bun\.lock$|LICENSE$)/
const unpublished = /(?:^|\/)(?:test|tests|__tests__|fixtures|e2e|examples)\/|\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:playwright|vitest)[^/]*\.config\.ts$/
const renderedUi = /^packages\/(?:ui|console-generated|frontend-console|plugins\/console\/ui)\/(?:.*\/)?(?:[^/]+\.(?:tsx?|css|html)|locales\/[^/]+\.json)$/
export function isPublishedPath(path: string): boolean {
  if (docNames.some(name => path === `docs/sdk/${name}`)) return true
  return publishedRoots.test(path) && !unpublished.test(path)
}

export type Commit = { sha: string; message: string; files: string[] }
export function commitsSince(runner: Runner, from: string, to = 'HEAD'): Commit[] {
  const output = checked(runner, 'git', ['log', '--reverse', '--diff-merges=first-parent', '--no-renames', '--name-only', '--format=%x01%H%x00%B%x00', `${from}..${to}`])
  return output.split('\x01').filter(Boolean).map(entry => {
    const [sha, message, files] = entry.split('\x00')
    return { sha, message: message.trim(), files: files.split('\n').filter(Boolean) }
  })
}

const markedLabel = /^(?:type:\s*)?(breaking(?:[ -]change)?|feature|enhancement)$/i
function titleMarks(title: string): string[] {
  const match = /^(\w+)(?:\([^)]*\))?(!)?:/.exec(title)
  return [...(match?.[1].toLowerCase() === 'feat' ? ['feature'] : []), ...(match?.[2] ? ['breaking change'] : [])]
}
/** Why a change cannot go into a patch release; empty when nothing marks it as breaking or as a feature. */
export function marks(commit: Commit, pullRequests: PullRequest[]): string[] {
  const found = new Set(titleMarks(commit.message))
  if (/^BREAKING[ -]CHANGE:/m.test(commit.message)) found.add('breaking change')
  for (const pr of pullRequests) {
    for (const item of [pr, ...pr.closingIssuesReferences.nodes]) {
      titleMarks(item.title).forEach(mark => found.add(mark))
      for (const { name } of item.labels.nodes) if (markedLabel.test(name)) found.add(`label "${name}" on #${item.number}`)
    }
  }
  return [...found]
}

const bugLabel = /^(?:type:\s*)?bug$/i
/** An explicit statement that the change is a fix. A missing breaking or feature mark is not one. */
function hasFixSignal(pullRequests: PullRequest[]): boolean {
  return pullRequests.some(pr => [pr, ...pr.closingIssuesReferences.nodes]
    .some(item => /^fix(?:\([^)]*\))?:/i.test(item.title) || item.labels.nodes.some(({ name }) => bugLabel.test(name))))
}

const unreleasedHeading = /^## Unreleased[ \t]*\n/m
export function splitChangelog(text: string) {
  const heading = unreleasedHeading.exec(text)
  const start = heading ? heading.index : text.search(/^## /m)
  if (start < 0) throw new Error('CHANGELOG.md has no release sections')
  const after = heading ? start + heading[0].length : start
  const next = heading ? text.slice(after).search(/^## /m) : 0
  const end = next < 0 ? text.length : after + next
  return { before: text.slice(0, start), body: text.slice(after, end).trim(), rest: text.slice(end) }
}
export const changelogMarked = (body: string) => /^#{3,}\s*(?:breaking|added|features?)\b|\*\*\s*breaking|^[-*]\s+breaking\b/im.test(body)

function replaceOnce(text: string, search: string, replacement: string, path: string): string {
  const parts = text.split(search)
  if (parts.length !== 2) throw new Error(`${path}: expected exactly one ${JSON.stringify(search)}, found ${parts.length - 1}`)
  return parts.join(replacement)
}
const versionBlock = /(<!-- release-version:start -->\n)[\s\S]*?(\n<!-- release-version:end -->)/
export function releaseFiles(read: (path: string) => string, previous: string, version: string, date: string, fallback: string[]): Map<string, string> {
  const files = new Map<string, string>()
  const edit = (path: string, change: (text: string) => string) => files.set(path, change(files.get(path) ?? read(path)))
  for (const name of releasePackages) {
    const path = `packages/${name}/package.json`
    edit(path, text => replaceOnce(text, `"version": "${previous}"`, `"version": "${version}"`, path))
    edit('bun.lock', text => {
      const head = `"name": "@workbasehq/${name}",\n      "version": "`
      return replaceOnce(text, `${head}${previous}"`, `${head}${version}"`, 'bun.lock')
    })
  }
  for (const path of ['packages/plugins/package.json', 'bun.lock']) {
    edit(path, text => replaceOnce(text, `"@workbasehq/core": "${previous}"`, `"@workbasehq/core": "${version}"`, path))
  }
  const config = 'packages/core/src/config.ts'
  edit(config, text => replaceOnce(text, `CORE_VERSION = '${previous}'`, `CORE_VERSION = '${version}'`, config))
  edit('CHANGELOG.md', text => {
    const { before, body, rest } = splitChangelog(text)
    return `${before}## Unreleased\n\n## ${version} — ${date}\n\n${body || fallback.join('\n')}\n\n${rest}`
  })
  edit('docs/sdk/release.md', text => {
    if (!versionBlock.test(text)) throw new Error('docs/sdk/release.md: the release-version block is missing')
    const block = `Latest prepared version: **${version}** for \`@workbasehq/core\`, \`@workbasehq/plugins\` and\n\`@workbasehq/mcp\`, release tag \`sdk-v${version}\`, publisher check\n\`--expect-version ${version}\`. See the [changelog](../../CHANGELOG.md).`
    return text.replace(versionBlock, (_match, start: string, end: string) => start + block + end)
  })
  return files
}

export type Plan =
  | { kind: 'none'; reason: string }
  | { kind: 'release'; base: string; previous: string; version: string; commits: (Commit & { pullRequests: PullRequest[] })[]; files: Map<string, string>; refusals: string[]; ui: boolean }

export function planRelease(options: { runner: Runner; repository?: string; date: string; offline?: boolean }): Plan {
  const { runner, repository, date, offline } = options
  const tags = (args: string[]) => checked(runner, 'git', ['tag', ...args, '--list', 'sdk-v*']).split('\n').filter(tag => /^sdk-v\d+\.\d+\.\d+$/.test(tag))
  const order = (a: string, b: string) => {
    const left = parseVersion(a.slice(5)), right = parseVersion(b.slice(5))
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
  }
  const tag = tags(['--merged', 'HEAD']).sort(order).at(-1)
  if (!tag) throw new Error('No sdk-v* tag is reachable from HEAD; fetch the full history and tags')
  const previous = tag.slice(5), current = versionAt(runner, 'HEAD')
  const changed = checked(runner, 'git', ['diff', '--no-renames', '--name-only', tag, 'HEAD']).split('\n').filter(isPublishedPath)
  if (!changed.length) return { kind: 'none', reason: `No change in the published packages since ${tag}` }
  if (current !== previous) return { kind: 'none', reason: `main is at ${current} but the last tag is ${tag}; publish or revert that release first` }
  const version = nextPatch(previous)
  if (tags([]).includes(`sdk-v${version}`)) throw new Error(`Tag sdk-v${version} already exists outside main; a published version is never replaced`)
  if (!offline && !repository) throw new Error('GITHUB_REPOSITORY is required')
  const commits = commitsSince(runner, tag).map(commit => ({ ...commit, pullRequests: offline ? [] : pullRequestsOf(runner, repository!, commit.sha) }))
  const published = commits.filter(commit => commit.files.some(isPublishedPath))
  const refusals = published.flatMap(commit => marks(commit, commit.pullRequests).map(mark => `${commit.sha}: ${mark}`))
  const read = (path: string) => checked(runner, 'git', ['show', `HEAD:${path}`])
  if (changelogMarked(splitChangelog(read('CHANGELOG.md')).body)) refusals.push('CHANGELOG.md Unreleased: marked as breaking or as a feature')
  const fallback = [...new Set(published.map(commit => commit.pullRequests.length
    ? commit.pullRequests.map(pr => `- ${pr.closingIssuesReferences.nodes[0]?.title ?? pr.title} (PR #${pr.number})`).join('\n')
    : `- ${commit.message.split('\n')[0]}`))]
  return {
    kind: 'release', base: checked(runner, 'git', ['rev-parse', 'HEAD']).trim(), previous, version, commits, refusals,
    files: releaseFiles(read, previous, version, date, fallback), ui: changed.some(path => renderedUi.test(path)),
  }
}

type ReleasePlan = Extract<Plan, { kind: 'release' }>
const quoted = (title: string) => `\`${title.replaceAll('`', "'")}\``
const changeLine = (commit: ReleasePlan['commits'][number]) => {
  const refs = commit.pullRequests.map(pr => `#${pr.number}`).join(', ') || 'no PR found'
  return `- ${refs} ${commit.sha} ${quoted(commit.message.split('\n')[0])}`
}
const unclassified = (plan: ReleasePlan) => plan.commits.filter(commit => commit.files.some(isPublishedPath) && !hasFixSignal(commit.pullRequests))
export function describePlan(plan: ReleasePlan): string {
  const changes = plan.commits.map(changeLine), unknown = unclassified(plan)
  const check = unknown.length ? ['', '## Unclassified changes', '', 'No `fix:` title or `bug` label says that these are fixes:', '',
    ...unknown.map(changeLine), '', '- [ ] Each unclassified change above is only a fix.'] : []
  return [`Planned version: ${plan.version} (previous sdk-v${plan.previous}, main ${plan.base})`, '', '## Included changes', '', ...changes, ...check,
    '', '## Changed files', '', ...[...plan.files.keys()].map(path => `- ${path}`)].join('\n')
}
export const releaseBody = (plan: ReleasePlan) => `${describePlan(plan)}

## Before merging

Merging publishes: once the push CI of the merge commit is green, the tag \`sdk-v${plan.version}\`
is created and \`release.yml\` is started. Merge only when the standing patch release
conditions in docs/sdk/release.md hold. To stop, close this PR.

- [ ] \`check\` is green on the exact head.
- [ ] An independent review approved that head.
- ${plan.ui ? 'Rendered UI changed. Visual verdict (add the link to the recorded PASS): ' : 'No rendered UI file changed; no visual verdict is needed.'}
`

type Pull = { number: number; state: string; head: { sha: string } }
export type Outcome = { status: 'none' | 'unchanged' | 'closed' | 'created' | 'updated'; message: string }
export function prepareRelease(options: { runner: Runner; repository?: string; date: string; dryRun?: boolean; offline?: boolean; log?: (line: string) => void }): Outcome {
  const { runner, repository, dryRun, log = console.log } = options
  if (options.offline && !dryRun) throw new Error('--offline is only allowed with --dry-run')
  const plan = planRelease(options)
  if (plan.kind === 'none') {
    log(plan.reason)
    return { status: 'none', message: plan.reason }
  }
  const refusal = plan.refusals.length ? `Refusing to continue as a patch release; release this as a minor or major version by hand:\n${plan.refusals.join('\n')}` : ''
  if (dryRun) {
    log(describePlan(plan))
    if (options.offline) log('\nOffline: pull request and issue labels were not checked.')
    const verdict = unclassified(plan).length
      ? 'No breaking or feature mark was found, but that does not prove a patch: check that each change listed under "Unclassified changes" is only a fix.'
      : 'Every change to the published packages has a fix signal and none is marked as breaking or as a feature.'
    log(`\n${refusal || verdict}\nDry run: nothing was written or pushed.`)
    return { status: 'none', message: refusal || 'dry run' }
  }
  if (refusal) throw new Error(refusal)

  const repo = `repos/${repository}`, title = `Release SDK ${plan.version}`
  const branchRef = api<{ ref: string; object: { sha: string } }[]>(runner, `${repo}/git/matching-refs/heads/${releaseBranch}`)
    .find(ref => ref.ref === `refs/heads/${releaseBranch}`)
  const pulls = api<Pull[]>(runner, `${repo}/pulls?head=${repository!.split('/')[0]}:${releaseBranch}&base=main&state=all&per_page=100`)
  const open = pulls.find(pull => pull.state === 'open')
  let head = branchRef?.object.sha, current = false
  if (head) {
    const commit = api<{ message: string; parents: { sha: string }[] }>(runner, `${repo}/git/commits/${head}`)
    if (!commit.message.includes(marker)) throw new Error(`${releaseBranch} has commits this automation did not make; delete the branch to continue`)
    current = commit.parents[0]?.sha === plan.base
  }
  const finish = (status: Outcome['status'], message: string): Outcome => {
    log(message)
    // A PR opened with the workflow token does not start CI by itself.
    const runs = api<{ total_count: number }>(runner, `${repo}/actions/workflows/ci.yml/runs?head_sha=${head}&event=workflow_dispatch&per_page=1`)
    if (!runs.total_count) checked(runner, 'gh', ['workflow', 'run', 'ci.yml', '--repo', repository!, '--ref', releaseBranch])
    return { status, message }
  }
  if (current) {
    if (open) return finish('unchanged', `Release PR #${open.number} is already up to date`)
    const closed = pulls.find(pull => pull.head.sha === head)
    if (closed) {
      const message = `Release PR #${closed.number} was closed; not opening another one until main changes`
      log(message)
      return { status: 'closed', message }
    }
  } else {
    const tree = api<{ sha: string }>(runner, `${repo}/git/trees`, {
      base_tree: checked(runner, 'git', ['rev-parse', 'HEAD^{tree}']).trim(),
      tree: [...plan.files].map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
    })
    head = api<{ sha: string }>(runner, `${repo}/git/commits`, { message: `${title}\n\n${marker}`, tree: tree.sha, parents: [plan.base] }).sha
    // The branch belongs to this automation (checked above), so it is moved onto the current main.
    if (branchRef) api(runner, `${repo}/git/refs/heads/${releaseBranch}`, { sha: head, force: true }, 'PATCH')
    else api(runner, `${repo}/git/refs`, { ref: `refs/heads/${releaseBranch}`, sha: head })
  }
  if (open) {
    api(runner, `${repo}/pulls/${open.number}`, { title, body: releaseBody(plan) }, 'PATCH')
    return finish('updated', `Updated release PR #${open.number} for ${plan.version}`)
  }
  const created = api<Pull>(runner, `${repo}/pulls`, { title, body: releaseBody(plan), head: releaseBranch, base: 'main' })
  return finish('created', `Opened release PR #${created.number} for ${plan.version}`)
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  try {
    const unknown = args.find(arg => arg !== '--dry-run' && arg !== '--offline')
    if (unknown) throw new Error(`Unknown argument: ${unknown}`)
    prepareRelease({ runner: runIn(process.cwd()), repository: process.env.GITHUB_REPOSITORY, date: new Date().toISOString().slice(0, 10),
      dryRun: args.includes('--dry-run'), offline: args.includes('--offline') })
  } catch (error) { console.error((error as Error).message); process.exitCode = 1 }
}
