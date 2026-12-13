## Summary

Takes `integration/preview` (source head fe58760b) into `main` (fa30e8f) as one squash-style change, plus the follow-up PRs below. The author sandbox could not write git metadata, so the merge was reproduced as a per-file three-way merge. Total: `git diff --stat fa30e8f..HEAD` = 146 files, +8868/-606. Per-row file lists are in the map. The `integration/preview` row lists the area of the diff, because its full list is that stat output.

## Preservation map

| Source (head) | Files in the final tree | Handling |
|---|---|---|
| `integration/preview` (fe58760b), 29 commits | `docs/sdk/*` (7 files); `packages/core/src/{console-*,query/*,kernel/*}` and their tests; `packages/console-generated/src/*`; `packages/frontend-console/{src,test,e2e}`; `packages/mcp/{src,test}` (feedback, structured-submit, receipt, docs); `packages/plugins/console/{src,test}`; `packages/ui/src/{data-table,detail-page,layout,vendor/tiketo}`; `scripts/*` | Taken in full. Overlap with main-only commits was resolved by keeping both sides. |
| #380 (b8ec6835) | `packages/frontend-console/e2e/detail-context-actions.spec.ts`, `e2e/detail-identity.spec.ts`, `test/audit-list-states.test.tsx`, `test/detail-identity.test.tsx`, `scripts/sdk-scan-policy.json` | All hunks applied. |
| #381 (a2fc5096) | `packages/frontend-console/test/application-access.test.tsx`, `packages/plugins/console/test/widgets.test.ts` | All hunks applied. The assertion values cite A1 #331 typography. |
| #384 + #385 (1eef6bea; #385 c7f4894c) | `.github/workflows/ci.yml` (evidence step), `packages/console-generated/src/screens.tsx`, `packages/frontend-console/src/styles.css`, `packages/ui/src/data-table/DataTable.tsx`, `packages/frontend-console/e2e/list-v2-acceptance.spec.ts`, `e2e/list-v2-evidence.ts`, `scripts/check-list-v2-evidence.ts`, `scripts/test/list-v2-evidence.test.ts`, `scripts/sdk-bootstrap-workflows.test.ts` | Applied. Where #384 and preview conflicted, #384 won because it descends from fe58760b. |
| #369 / #373 | — | Superseded by this merge. Whether any #373 hunk is absent from the final tree was not checked. The #373 diff was not available to the author, so this is unverified. |
| #378 / #367, #366 / #316 | — | Not in this change, per the issue. |

Main-only commits kept (#343, #358, #370, #387):
- `list-v2-acceptance.spec.ts`: the G1 test combines preview's display-preference setup with main's `bounds` vs Actions-cell assertion.
- `packages/mcp/test/disposable-state-root.test.ts`: main's #387 version is kept. Preview's `test/fixtures/disposable-state-root.mjs` is dropped because the main test does not use it.
- main's `disposable.ts` `resolve()`, `vite.ts` optimizeDeps, the NOTICE pin and the 0.4.2 version bumps are kept as they were.

## The 34 List v2 failures: verdicts

Limit: Chromium cannot launch in the author sandbox (`bootstrap_check_in ... Permission denied`), so I could not run the spec and have no measured base/head values. The verdicts below are inferred statically from reading the diff of the spec and source against main, plus the exact-head CI result, where `test:list-v2-acceptance` is green with 0 failed. I did not capture failure messages locally. The file:line values are in `packages/frontend-console/e2e/list-v2-acceptance.spec.ts`. Find them by title or by the quoted comment.

| Group | Verdict | Cause and where |
|---|---|---|
| A2 empty affected controls ×4 | SPEC-DRIFT | The A3a (#344) richer fixture moves Access and adds sortable headers. The old `td:nth-child` and fixed counts are replaced by role-based locators (`accessCells`, `ordinaryCells`). Comment "A3a bfef820 (#344)". |
| G2 mobile empty message ×1 | SPEC-DRIFT | D s3 (#357) gives configured views contextual empty copy, so the spec asserts `listS3EmptyViewHeading` and `listS3EmptyViewHelp`. The comment cites cda97da (#357). |
| #291 table typography ×2 | SPEC-DRIFT | A1 (#331) 12px / 17.76px in both densities, comfortable 66 / compact 54 rows, desktop h1 32px. The source is `styles.css` and `DataTable.tsx`, from #384/#385 N1/N2. |
| G4–G6 polish ×12 | SPEC-DRIFT | The A2 (#342) shared sidebar is 224px (was 206). The R1/R294 breakpoints move to 850/1280 with the compact toolbar. The comment cites A2 481625f (#342). The R1/R294 and filter-scenario mappings are inferred from the spec diff. Filter scenarios use the Amount range filter (A3c #350) in place of the `active` checkbox. |
| G6 held skeletons → results / filtered empty ×1 | SPEC-DRIFT | Same #357 empty copy, and the filter setup moved to A3c Amount. |
| #259 filter control geometry ×4 | REGRESSION (fixed in source) | Source fixes are `styles.css` (+175) and `RangeFilter.tsx`. The assertions are unchanged. Inferred from the diff, not measured: the N1 compact-row and badge line-height change in `styles.css` is the likely cause of the 39px vs 36px delta going away. |
| #259 long Columns containment ×10 | SPEC-DRIFT + REGRESSION | The fixed counts (40/10/3/3) are replaced by role-based counts, because the richer fixture has more columns. The N3 conditional overflow in `DataTable.tsx` and `styles.css` is the source fix. |

No UNRESOLVED group remains at the exact head, because CI is green. I cannot give per-test measured receipts. A reviewer or the CI evidence artifact (`check-list-v2-evidence`) has to supply those.

### Assertions that need reviewer judgment

I did not find a way to prove these safe without a browser, and I did not change them:
- The per-group counts in the Columns containment test were relaxed to `toBeGreaterThan(0)`. Exact totals are still asserted for access cells (10) and ordinary cells ((columnheaders-2)×10). The other groups are not pinned to an exact count.
- The paging control count at 1232px is now `[3, 7|9]` instead of a width-based choice (comment: reference footer padding moved the breakpoint).
- The desktop overflow cue asserts "cue iff the scroller overflows (1px)" instead of a fixed cue (line ~736, cites A3a #344 and ad65b253:1801).

## Verification

Ran locally:
- `bun run typecheck` passes.
- The `ui`, `frontend-console` and `console-generated` suites pass.
- The root vitest run, the vitest tools suites, `bun test` and the `test:mcp` run had sandbox-only failures: `npm pack` EPERM in `~/.npm`, a missing `WORKBASE_PRIVATE_TERMS`, and process inspection and Chromium launch being denied.

Not run locally: `test:list-v2-acceptance` and all browser assertions (Chromium cannot launch). They are delegated to the PR's required `check` job, which covers `test:list-v2-acceptance`, `test:mcp`, sdk-pack, boundary and the public scan.

Refs #315 #317 #362 #367 #380 #381 #384
