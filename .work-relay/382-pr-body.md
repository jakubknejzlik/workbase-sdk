## Summary

Takes `integration/preview` (fe58760b) into `main` (fa30e8f) as one change and carries over the open follow-up PRs listed in the preservation map. Because the author sandbox could not write git metadata, the merge was reproduced as a per-file three-way merge on the working tree. It lands as a squash-style change, not a merge commit.

## Preservation map

Per-row file lists come from `git diff --stat main...<head>` (the sources are fetched refs) compared with the final tree.

| Source (head) | Files in the final tree |
|---|---|
| `integration/preview` (fe58760b) | `git diff --stat main...fe58760b`: 141 files, +8728/-500. They cover `docs/sdk/*`, `packages/console-generated/src/*`, `packages/core/src/{console-*,query/*,kernel/*}`, `packages/frontend-console/{src,test,e2e,e2e/runtime}`, `packages/mcp/{src,src/feedback,test}`, `packages/plugins/console/*` and `packages/ui/src/{data-table,detail-page,layout,styles.css,vendor/tiketo}`. All are in the tree; the only dropped file is `packages/mcp/test/fixtures/disposable-state-root.mjs` (below). |
| #380 (b8ec6835) | `e2e/detail-context-actions.spec.ts`, `e2e/detail-identity.spec.ts`, `test/audit-list-states.test.tsx`, `test/detail-identity.test.tsx`, `scripts/sdk-scan-policy.json`: all applied. |
| #381 (a2fc5096) | `test/application-access.test.tsx`, `plugins/console/test/widgets.test.ts`: applied. |
| #384 + #385 (1eef6bea; #385 c7f4894c) | `ci.yml` evidence step, `console-generated/src/screens.tsx`, `e2e/list-v2-acceptance.spec.ts`, `e2e/list-v2-evidence.ts`, `frontend-console/src/styles.css`, `ui/src/data-table/DataTable.tsx`, `scripts/check-list-v2-evidence.ts`, `scripts/test/list-v2-evidence.test.ts`, `scripts/sdk-bootstrap-workflows.test.ts`: applied. |
| #369 / #373 (c82ab9b6) | #373 is not an ancestor of fe58760b or of #380 b8ec6835. Of its 7 files, `test/application-access.test.tsx` and `plugins/console/test/widgets.test.ts` equal #373 byte-for-byte; the other 5 equal #380 b8ec6835 (blob identity only, not a correctness verdict). No #373 hunk is missing from the tree. |
| #378 / #367, #366 / #316 | Not in this change (#367 and #316 stay open). |

## Main-only commits kept

- `list-v2-acceptance.spec.ts`: the G1 test combines preview's display-preference setup with main's `bounds` vs Actions-cell assertion.
- `packages/mcp/test/disposable-state-root.test.ts`: main's #387 version is kept. Preview's `test/fixtures/disposable-state-root.mjs` is dropped because the main test does not use it.
- main's `disposable.ts` `resolve()`, `vite.ts` optimizeDeps, the NOTICE pin and the 0.4.2 version bumps are kept as they were.

## The 34 List v2 failures: verdicts

Receipts come from diff analysis (`git log` and `git diff main...fe58760b` on the spec, `styles.css`, `DataTable.tsx`, `screens.tsx`) plus hosted CI on the exact head. No local browser run was possible (Chromium cannot launch in the author sandbox). Owner adjudication: 12 REGRESSION, 16 SPEC-DRIFT, 6 UNRESOLVED until the two items below landed. Browser proof of those 6 is the hosted `check` job on this head.

| Group | Verdict | Old -> new, contract, location |
|---|---|---|
| G4-G6 polish x12 | REGRESSION, fixed in source | Compact row measured 131.6/149.4px, expected 54px. Fixed by `styles.css:158/174/178` and `DataTable.tsx:55` (#384/#385 N1/N2). Contracts: #331 A1 (66/54/45 rows, 12px/17.76px), #342 A2 (sidebar 224), reference title 32/400, A3a cue-iff-overflow + #315 + #344. |
| A2 empty controls x4 | SPEC-DRIFT | Missing elements: A3a (#344) rich fixture and role-based locators replace the old element lookups. |
| G2 x1 | SPEC-DRIFT | D s3 (#357) contextual empty copy replaces the old message. |
| G6 skeletons x1 | SPEC-DRIFT | #357 copy and A3c (#350) filter. |
| #259 long Columns x10 | SPEC-DRIFT | Role-based per-group counts replace the old selectors; N3 conditional overflow rule from #384. |
| #259 filter geometry x4 | now asserted exactly | The Access select renders at 36px (the 39px was the preview baseline). The spec now asserts exactly 36px for it, derives the inventory of all user-visible filter controls from the DOM and checks it equals the seven named ones, and restores cross-control top alignment for every same-row pair (the caption-band exemption cited no accepted A3c rule). The hidden 1px mirror select stays excluded. |
| #291 typography x2 | now asserted exactly | The `> 0` inventory is replaced by exact counts derived from the fixture (8 data columns + Access + Actions = 10 headers, 10 rows): ordinary cells `(headers-2)*10` (80), access content 10, access buttons 10, sortable headers `headers-3` (7), plain headers 3 (Access, Actions, and Status, an enum without a sort hint, `list-model.ts:82`). 12px/17.76px stays asserted for every group, including nested text. |

Paging boundary at 200% text (`paging: 200% text boundary`): host-measured (Chromium 145, 32px root, en/cs x pages 900/1000, 176 samples) last collapsed viewport 1279 (3 controls), first full viewport 1280 (9 for page 900, 7 for page 1000); list-footer content box 959 -> 960px = 30rem (`ui/src/data-table/list-page.tsx:75`; 280px shell + 2 x 20px footer padding + 960px). Cases 1110/1231/1233 are kept; 1279 and 1280 are added and the expectation boundary is 1280 (the earlier derived 1272 was wrong by 8px).

#291 plain headers: the fixture Status header's accessible name is its long caption, so the exact name 'Status' never matched; plain headers are now the column headers without a sort button (Application access, Actions, Status = 3, expected count unchanged).

#259 filter geometry: the type exclusion in the inventory now applies to INPUT only (the Approved toggle is a BUTTON role=combobox); same-row alignment compares controls of different cells in the same row and band (the stacked operator and bound inside one RangeFilter cell are not one row); each control records `labelBottom` and `bottom` and must sit under its own visible label. Open finding (not asserted away): the Approved cell's multi-line legend places its toggle well below the Name control in the same cell row; it stays a UI finding.

## Verification

Run locally: `bun run lint`, `tsc --noEmit -p packages/frontend-console`, and `playwright test --list -c playwright.list-v2.config.ts` (268 tests load). Browser acceptance (`test:list-v2-acceptance`), `test:mcp`, sdk-pack, boundary and the public scan are delegated to the hosted `check` job on the exact head.

Refs #315 #317 #362 #367 #380 #381 #384
