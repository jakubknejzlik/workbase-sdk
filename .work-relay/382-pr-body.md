## Summary

Takes `integration/preview` (fe58760b) into `main` (fa30e8f) as one change and carries over the open follow-up PRs listed in the preservation map. Because the author sandbox could not write git metadata, the merge was reproduced as a per-file three-way merge on the working tree. It lands as a squash-style change, not a merge commit.

## Preservation map

| Source | Handling |
|---|---|
| `integration/preview` fe58760b | Taken in full. Overlap with main-only commits was resolved by keeping both sides. `git diff --stat main...fe58760b` shows the file list. |
| #380 (b8ec6835) | Applied cleanly: `e2e/detail-context-actions.spec.ts`, `e2e/detail-identity.spec.ts`, `test/audit-list-states.test.tsx`, `test/detail-identity.test.tsx`, `scripts/sdk-scan-policy.json`. |
| #381 (a2fc5096) | Applied cleanly: `test/application-access.test.tsx`, `plugins/console/test/widgets.test.ts`. |
| #384 + #385 (1eef6bea) | Applied: `ci.yml` evidence step, `screens.tsx`, `list-v2-acceptance.spec.ts`, `list-v2-evidence.ts`, `styles.css`, `DataTable.tsx`, `check-list-v2-evidence.ts`, `list-v2-evidence.test.ts`, `sdk-bootstrap-workflows.test.ts`. Where #384 and preview conflicted, #384 won (it descends from fe58760b). |
| #369 / #373 | Superseded by this merge. No #373 hunk was checked individually. |
| #378 / #367, #366 / #316 | Not in this change. |

## Main-only commits kept

- `list-v2-acceptance.spec.ts`: the G1 test combines preview's display-preference setup with main's `bounds` vs Actions-cell assertion.
- `packages/mcp/test/disposable-state-root.test.ts`: main's #387 version is kept. Preview's `test/fixtures/disposable-state-root.mjs` is dropped because the main test does not use it.
- main's `disposable.ts` `resolve()`, `vite.ts` optimizeDeps, the NOTICE pin and the 0.4.2 version bumps are kept as they were.

## Verification

Ran locally:
- `bun run typecheck` passes.
- The `ui`, `frontend-console` and `console-generated` suites pass.
- The root vitest run, the vitest tools suites, `bun test` and the `test:mcp` run had sandbox-only failures. These were `npm pack` EPERM in `~/.npm`, a missing `WORKBASE_PRIVATE_TERMS`, and process inspection and Chromium launch being denied. They are delegated to CI.

Not run locally: `test:list-v2-acceptance`. Chromium could not launch in the author sandbox (`bootstrap_check_in ... Permission denied`), so no browser assertion executed. The 34 List v2 failures were therefore **not re-diagnosed here**, and no verdicts are recorded. The assertion changes applied are those from #384 and #385, which cite A1 #331 typography and the A2 #342 224px sidebar. Trusted CI on the exact head must run `test:list-v2-acceptance`, `test:mcp`, sdk-pack, boundary and the public scan, and any remaining failure goes through the normal fix loop.

Refs #315 #317 #362 #367 #380 #381 #384
