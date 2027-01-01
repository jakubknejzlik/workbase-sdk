# Agent instructions

These rules apply to every agent that works in this repository. Build, test and
leak-guard commands are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Public repository

Never write customer, company or person names, private links, identifiers, log
excerpts or details of private repositories into code, tests, commits, issues or
pull requests. Use invented, domain-neutral data.

## Decide without asking

When an issue leaves a detail open and a later change can undo it, choose the
simplest option within the scope of the issue. List it in the PR under
"Decisions made" and continue.

## Reserved for the owner

Stop and ask one question when the work needs any of these:

- a UI pattern that is not approved yet, see the
  [UI definition of done](docs/ui/sdk-ui-definition-of-done.md);
- a breaking change of the public API, or a release that is not a patch;
- access for new people or services, credentials, paid resources;
- deleting or irreversibly rewriting stored data;
- publishing a public demo.

### Autonomous development, until the owner revokes it

The owner approved autonomous development on 2027-01-01. Until the owner revokes
it, agents decide these without asking:

- a new UI pattern: choose the simplest one that fits, record the interaction
  flow and the whole-page reference in the pattern record, and list the choice in
  the PR under "Decisions made";
- a breaking change of the public API, with migration notes in `CHANGELOG.md`;
- a minor or breaking release, under the conditions in
  [release.md](docs/sdk/release.md#all-releases-during-autonomous-development).

The other items in the list above stay reserved for the owner, and so does a
change of the direction of the product. CI, independent review and the
independent visual verdict stay mandatory. When the owner revokes this, the list
above applies in full again.

## Merging

- A change merges after green required CI and an independent approval of the
  exact head.
- Every UI PR also needs the independent visual verdict from the UI definition
  of done.
- The maintainer merges changes to sign-in and permissions, access locks,
  database migrations, `.github/workflows/`, the leak guards and scan policies,
  and exported public API. Issues that touch them carry the label `autonomy:pr`.
  The changed files decide, not the label: if the label is missing, stop before
  merge and hand the PR to the maintainer.
- Never skip, weaken or delete a test or a scan to get a green run.

## Releases

Patch releases have a standing owner approval with conditions in
[release.md](docs/sdk/release.md#patch-releases-standing-owner-approval). Coding
agents never create a `sdk-v*` tag: pushing one publishes the packages to npm.
