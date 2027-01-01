import { spawnSync } from 'node:child_process'

/** Shared by the two patch release scripts. All effects go through one injectable runner. */
export type Runner = (command: string, args: string[], input?: string) => { status: number | null; stdout: string; stderr: string }
export const runIn = (cwd: string): Runner => (command, args, input) => {
  const result = spawnSync(command, args, { cwd, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.error) throw result.error
  return result
}
export const releaseBranch = 'release/patch'
export const releasePackages = ['core', 'plugins', 'mcp'] as const
/** In the message of every commit that prepare makes. */
export const marker = 'Release-Automation: patch'

export function checked(runner: Runner, command: string, args: string[], input?: string): string {
  const result = runner(command, args, input)
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')} failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
export function api<T>(runner: Runner, path: string, body?: object, method = 'POST'): T {
  const args = ['api', path, ...(body ? ['--method', method, '--input', '-'] : [])]
  return JSON.parse(checked(runner, 'gh', args, body ? JSON.stringify(body) : undefined)) as T
}
export type Label = { name: string }
export type PullRequest = {
  number: number; title: string; merged: boolean; baseRefName: string; headRefName: string; headRefOid: string; isCrossRepository: boolean
  mergeCommit: { oid: string } | null
  labels: { nodes: Label[] }
  closingIssuesReferences: { nodes: { number: number; title: string; labels: { nodes: Label[] } }[] }
}
const pullRequestQuery = `query($owner:String!,$name:String!,$oid:GitObjectID!){repository(owner:$owner,name:$name){object(oid:$oid){... on Commit{associatedPullRequests(first:10){nodes{number title merged baseRefName headRefName headRefOid isCrossRepository mergeCommit{oid} labels(first:50){nodes{name}} closingIssuesReferences(first:20){nodes{number title labels(first:50){nodes{name}}}}}}}}}}`
/** Merged pull requests into main that brought this commit. */
export function pullRequestsOf(runner: Runner, repository: string, sha: string): PullRequest[] {
  const [owner, name] = repository.split('/')
  const output = checked(runner, 'gh', ['api', 'graphql', '-f', `query=${pullRequestQuery}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `oid=${sha}`])
  const response = JSON.parse(output) as { data: { repository: { object: { associatedPullRequests: { nodes: PullRequest[] } } | null } } }
  const commit = response.data.repository.object
  if (!commit) throw new Error(`Commit ${sha} is unknown to GitHub`)
  return commit.associatedPullRequests.nodes.filter(pr => pr.merged && pr.baseRefName === 'main')
}
export function parseVersion(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match) throw new Error(`Not a stable version: ${version}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}
export function nextPatch(version: string): string {
  const [major, minor, patch] = parseVersion(version)
  return `${major}.${minor}.${patch + 1}`
}
export function versionAt(runner: Runner, ref: string, name: string = 'core'): string {
  return (JSON.parse(checked(runner, 'git', ['show', `${ref}:packages/${name}/package.json`])) as { version: string }).version
}
