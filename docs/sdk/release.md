# SDK 0.5.0 release preparation

The minor release candidate coordinates `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp` at **0.5.0**, with matching `CORE_VERSION`, plugins core peer
and lockfile. Private console workspaces ship through plugins and are not
separate published packages. The standalone MCP template keeps `{{SDK_VERSION}}`
placeholders so its generated manifests use the selected SDK version. See the
[0.5.0 changelog](../../CHANGELOG.md), [0.4.0 migration notes](migration-0.4.0.md)
and [runnable Workers configuration](../../packages/core/examples/README.md).

## Automated patch releases

Patch releases use this automated path. Minor and major releases are prepared and
tagged by hand. Prepare keeps the following block current.

<!-- release-version:start -->
Latest prepared version: **0.5.0** for `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`, release tag `sdk-v0.5.0`, publisher check
`--expect-version 0.5.0`. See the [changelog](../../CHANGELOG.md).
<!-- release-version:end -->

`release.yml` stays the only workflow that publishes. Two workflows feed it.

**Prepare** ([release-prepare.yml](../../.github/workflows/release-prepare.yml),
[script](../../scripts/release-prepare.ts)) runs on Monday and Thursday and by
hand. It does nothing when `main` has no change in the published packages since
the last `sdk-v*` tag, or when the version on `main` is not tagged yet. Otherwise
it opens or updates the one release PR from `release/patch`: patch bump,
`CHANGELOG.md` section, the version block of this section, and every included PR
and SHA. It then starts `ci.yml` on that branch.

It refuses a patch when a change in the published packages is marked as breaking
or as a feature: a `feat:` or `!:` title, a `BREAKING CHANGE:` footer, a
`breaking`, `feature` or `enhancement` label on the PR or the issue it closes, or
such a mark under `Unreleased` in the changelog. A missing mark is not proof of a
patch: every change to the published packages without a `fix:` title or a `bug`
label on its PR or closing issue is listed under "Unclassified changes", with one
checkbox to confirm that each is only a fix. The reviewer of the release PR
checks them and the
[standing approval](#patch-releases-standing-owner-approval) conditions. Merging
the release PR is the decision to publish.

**Publish** ([release-publish.yml](../../.github/workflows/release-publish.yml),
[script](../../scripts/release-publish.ts)) runs when `SDK CI` finishes on
`main`. Only for the merge commit of a release PR: it requires a green push run of
that exact SHA (and says whether it is missing, running or red), creates
`sdk-v<version>` on it and dispatches `release.yml` on the tag. A tag made with
the workflow token starts no workflow, so the dispatch is needed. `release.yml`
installs the checked archives into a clean consumer before it publishes. An
existing tag is never moved, and an existing `release.yml` run for the tag is not
started again.

Before it creates the tag, publish compares the plan with the merge. It stops,
with no tag and no `release.yml` run, when the head commit of the release PR was
not made by prepare, or when `main` got a commit that changes published paths
after the release was planned. The message names those commits. Commits outside
the published paths do not stop it.

Dry run, which writes nothing: dispatch the prepare workflow with `dry_run`, or
run `GITHUB_REPOSITORY=<owner/name> bun scripts/release-prepare.ts --dry-run`
with an authenticated `gh`. Add `--offline` to skip the label lookup.

Repository settings the maintainer has to provide:

- Settings → Actions → General → allow GitHub Actions to create and approve pull
  requests. Without it the release PR cannot be opened.
- Any tag rule for `sdk-v*` must let GitHub Actions create the tag.

### How to stop it

- One release: close the release PR. It is not reopened until `main` changes.
- Everything: disable `SDK patch release prepare` and `SDK patch release publish`
  under Actions (or `gh workflow disable`).
- After the merge but before CI is green: disable the publish workflow.

### Recovery

- CI of the merge commit failed by chance: rerun it; publish follows.
- It failed for a real reason: revert the release PR. The next prepare run then
  builds a new release that includes the fix.
- Publish stopped because the merge differs from the plan: revert the release
  commit on `main`, then run prepare again.
- Publish itself failed: dispatch the publish workflow with the merge SHA.
- `release.yml` failed: rerun that run. Published versions are skipped.

## Patch releases: standing owner approval

On 2026-12-31 the owner approved publishing patch releases without seeing the
screenshots first. The approval is permanent and covers a release only when all
of these are true:

- The version changes only in the patch position (`x.y.Z`).
- Every included change is a bug fix, a security fix, or a test, CI or
  documentation change. An unapproved UI pattern, a new feature, a breaking
  change or a migration that needs manual steps makes it a larger release.
- Hosted CI is green on the exact release SHA.
- An independent review approved that SHA.
- When rendered UI changed since the last published version, an independent
  visual reviewer recorded PASS on the combined-head screenshots.

Publish a security fix as soon as these gates pass. If any condition is not met,
the owner approves the release. Never move a published tag or replace a published
version: fix a bad release with the next patch.

## All releases during autonomous development

The owner approved autonomous development on 2027-01-01. Until the owner revokes
it, a minor or breaking release needs no owner approval when the last three
conditions above are met and:

- the version matches the content: a new feature or a breaking change raises at
  least the minor version while the SDK is below 1.0;
- `CHANGELOG.md` lists every new feature and breaking change, with migration
  notes for the breaking ones.

During this period the independent visual reviewer also replaces owner visibility
of the screenshots for these releases. The maintainer reports each release to the
owner after publication.

## Candidate scope

Start at main `5627cf7dd26b93c8eea4bbb7641d5d4d6f4e4a7a`, without cherry-picks.
The published 0.4.2 was built from `080589043a46b641d4bfac55a65c4729a440c416`.
The difference contains new features, so this is a minor release and needs the
owner's approval before publication.
Source of scope: [release tracker #438](https://github.com/jakubknejzlik/workbase-sdk/issues/438).

## Preparation checks

Local preparation runs frozen install, typecheck, lint, version consistency,
core/plugins version and validator tests, and serial console-generated and
frontend-console suites with a 15-minute cap each. Retain exact commands, exit
codes and skipped/failed gates in the handoff. Hosted release-PR CI is the main
gate; JARVIS opens the PR from the decision session and reports its exact-head
run URL and conclusion. Baseline failures are not a waiver.

Use only the existing maintainer vocabulary file for private-term guards; never
print or commit its contents. Run `git diff --check`, redacted gitleaks scans
of the branch diff and release ancestry, SDK boundary and public scans.
Never weaken scan policies or add exceptions. See [CONTRIBUTING.md](../../CONTRIBUTING.md).
Preparation adds no scanner, workflow, skip or allowlist changes.

## Phase 2: hosted validation and release evidence

The archive-only local rehearsal command is:

```sh
bash scripts/sdk-pack.sh --pack-only
```

Retain `dist-sdk/PROVENANCE.json`. Source commit, console asset-tree SHA
(`consoleArtifactsSHA`, `build-meta.json.sha` and HTML stamp), and archive SRI
are separate identities. Archive rehearsal does not replace hosted CI or clean
registry-consumer acceptance. Source: [packer](../../scripts/sdk-pack.sh),
[provenance](../../scripts/sdk-provenance.ts).

Before publication, capture the combined release head with synthetic data in
English at 1440, 1280, 900 and 390 px: worker list, Columns, Saved views, Access
detail, widget table and row drilldown. Retain real PNGs named
`<headSha>-r1-en-<width>-<state>.png` and `<headSha>-r1-manifest.json` containing
file, width, state and sha256. Inspect every image. Judge shell/sidebar geometry
from viewport captures at the top and after scrolling to the end; label any
full-page captures as content-only. Per-fix captures do not validate the combined
release. Keep evidence for JARVIS to upload with the combined head SHA. For a
[patch release](#patch-releases-standing-owner-approval) an independent visual
reviewer inspects it. For any other release the owner must see it before
publication.

## Publication handoff (not performed during preparation)

Preparation pushes only `release/sdk-v0.5.0` and creates no PR. JARVIS opens the
release PR toward main with title `Release SDK 0.5.0`, body `Part of #438`, all
included PRs and SHAs, and this status:

> Publication pending: tag sdk-v0.5.0 after green CI, independent review and fresh rendered evidence

Record the release PR URL and hosted CI run URL/conclusion as soon as they exist.
Every mandatory gate must be green at the concrete release SHA. After the visual
PASS of an independent reviewer (patch release) or owner visibility of the
combined SHA/evidence (any other release), green hosted gates and independent
review MERGE, the authorized decision session merges and pushes **one** real tag
`sdk-v0.5.0` on the reviewed main commit. No tag, workflow dispatch (including
dry run), merge, publication, deployment or consumer change occurs during
preparation.

Publication order is core → plugins → mcp. The tag workflow pins npm 11.5.1 and
uses GitHub Actions OIDC Trusted Publisher for this repository's `release.yml`
with no environment on all three packages. Real publication passes
`--expect-version 0.5.0 --provenance`. The tag run performs the existing release
gates once; do not dispatch an additional dry run. See
[release.yml](../../.github/workflows/release.yml) and
[sdk-publish.ts](../../scripts/sdk-publish.ts).

Before closing #438 or its fixes, retain exact source/tag, green CI and release
run URLs, all package versions, registry integrity/provenance links, a clean
0.5.0 consumer install proof, console SHA and screenshot identities. Announce
publication only after all three npm packages show 0.5.0 as latest. If retrying,
compare the integrity of an existing version: a publisher skip is not byte
verification. Consumer upgrades/deployments have their own scope. See
[consumption.md](consumption.md).
