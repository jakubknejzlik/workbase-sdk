#!/usr/bin/env bun
/** Tags a merged patch release commit after its green push CI and starts release.yml. It publishes nothing itself. */
import { api, checked, nextPatch, pullRequestsOf, releaseBranch, releasePackages, runIn, versionAt, type Runner } from './lib/release-automation'

type Run = { head_branch: string; status: string; conclusion: string | null; run_number: number }
export type Outcome = { status: 'skipped' | 'started' | 'exists'; message: string }
export function publishRelease(options: { runner: Runner; repository: string; sha: string; log?: (line: string) => void }): Outcome {
  const { runner, repository, sha, log = console.log } = options
  const done = (status: Outcome['status'], message: string): Outcome => { log(message); return { status, message } }
  if (!/^[a-f\d]{40}$/.test(sha)) throw new Error('A full commit SHA is required')
  if (runner('git', ['merge-base', '--is-ancestor', sha, 'HEAD']).status !== 0) throw new Error(`${sha} is not on main`)
  // Only a merged PR of the automation branch is published; minor and major releases stay manual.
  const release = pullRequestsOf(runner, repository, sha)
    .find(pr => pr.headRefName === releaseBranch && !pr.isCrossRepository && pr.mergeCommit?.oid === sha)
  if (!release) return done('skipped', `${sha} is not a merged patch release PR; nothing to publish`)

  const version = versionAt(runner, sha), expected = nextPatch(versionAt(runner, `${sha}^`))
  const config = checked(runner, 'git', ['show', `${sha}:packages/core/src/config.ts`])
  if (version !== expected || releasePackages.some(name => versionAt(runner, sha, name) !== version) || !config.includes(`CORE_VERSION = '${version}'`)) {
    throw new Error(`${sha} is not a consistent patch bump to ${expected}`)
  }
  const repo = `repos/${repository}`, tag = `sdk-v${version}`
  const ci = api<{ workflow_runs: Run[] }>(runner, `${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&per_page=100`)
    .workflow_runs.sort((a, b) => b.run_number - a.run_number)[0]
  if (!ci) throw new Error(`Push CI is missing for ${sha}`)
  if (ci.status !== 'completed') throw new Error(`Push CI is still running (${ci.status}) for ${sha}`)
  if (ci.conclusion !== 'success') throw new Error(`Push CI is red (${ci.conclusion}) for ${sha}`)

  type Target = { type: string; sha: string }
  const ref = api<{ ref: string; object: Target }[]>(runner, `${repo}/git/matching-refs/tags/${tag}`).find(item => item.ref === `refs/tags/${tag}`)
  if (ref) {
    const target = ref.object.type === 'tag' ? api<{ object: Target }>(runner, `${repo}/git/tags/${ref.object.sha}`).object : ref.object
    if (target.sha !== sha) throw new Error(`Tag ${tag} already exists on ${target.sha}; a published version is never replaced`)
  } else {
    api(runner, `${repo}/git/refs`, { ref: `refs/tags/${tag}`, sha })
    log(`Created tag ${tag} on ${sha}`)
  }
  const existing = api<{ workflow_runs: Run[] }>(runner, `${repo}/actions/workflows/release.yml/runs?head_sha=${sha}&per_page=100`)
    .workflow_runs.find(run => run.head_branch === tag)
  if (existing) return done('exists', `release.yml already ran for ${tag} (${existing.conclusion ?? existing.status}); rerun that run by hand if it failed`)
  // A tag created with the workflow token starts no workflow, so release.yml is dispatched on the tag.
  checked(runner, 'gh', ['workflow', 'run', 'release.yml', '--repo', repository, '--ref', tag, '-f', `expected_version=${version}`, '-f', 'dry_run=false'])
  return done('started', `Started release.yml for ${tag}`)
}

if (import.meta.main) {
  try {
    const { GITHUB_REPOSITORY: repository, RELEASE_SHA: sha } = process.env
    if (!repository || !sha) throw new Error('GITHUB_REPOSITORY and RELEASE_SHA are required')
    publishRelease({ runner: runIn(process.cwd()), repository, sha })
  } catch (error) { console.error((error as Error).message); process.exitCode = 1 }
}
