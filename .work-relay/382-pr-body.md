## Summary

Takes `integration/preview` (fe58760b) into `main` (fa30e8f) as one change and carries over the open follow-up PRs listed in the preservation map. Because the author sandbox could not write git metadata, the merge was reproduced as a per-file three-way merge on the working tree. It lands as a squash-style change, not a merge commit.

## Preservation map

Per-row file lists come from `git diff --stat main...<head>` (the sources are fetched refs) compared with the final tree.

| Source (head) | Files in the final tree |
|---|---|
| `integration/preview` (fe58760b) | `git diff --stat main...fe58760b`: 141 files, +8728/-500. They cover `docs/sdk/*`, `packages/console-generated/src/*`, `packages/core/src/{console-*,query/*,kernel/*}`, `packages/frontend-console/{src,test,e2e,e2e/runtime}`, `packages/mcp/{src,src/feedback,test}`, `packages/plugins/console/*` and `packages/ui/src/{data-table,detail-page,layout,styles.css,vendor/*}`. All are in the tree, including `packages/mcp/test/fixtures/disposable-state-root.mjs` (below). |
| #380 (b8ec6835) | `e2e/detail-context-actions.spec.ts`, `e2e/detail-identity.spec.ts`, `test/audit-list-states.test.tsx`, `test/detail-identity.test.tsx`, `scripts/sdk-scan-policy.json`: all applied. |
| #381 (a2fc5096) | `test/application-access.test.tsx`, `plugins/console/test/widgets.test.ts`: applied. |
| #384 + #385 (1eef6bea; #385 c7f4894c) | `ci.yml` evidence step, `console-generated/src/screens.tsx`, `e2e/list-v2-acceptance.spec.ts`, `e2e/list-v2-evidence.ts`, `frontend-console/src/styles.css`, `ui/src/data-table/DataTable.tsx`, `scripts/check-list-v2-evidence.ts`, `scripts/test/list-v2-evidence.test.ts`, `scripts/sdk-bootstrap-workflows.test.ts`: applied. |
| #369 / #373 (c82ab9b6) | #373 is not an ancestor of fe58760b or of #380 b8ec6835. Of its 7 files, `test/application-access.test.tsx` and `plugins/console/test/widgets.test.ts` equal #373 byte-for-byte; the other 5 equal #380 b8ec6835 (blob identity only, not a correctness verdict). No #373 hunk is missing from the tree. |
| #378 / #367, #366 / #316 | Not in this change (#367 and #316 stay open). |

## Main-only commits kept

- `list-v2-acceptance.spec.ts`: the G1 test combines preview's display-preference setup with main's `bounds` vs Actions-cell assertion.
- `packages/mcp/test/disposable-state-root.test.ts`: main's #387 version is kept unchanged. Preview's test is restored byte-identical as `packages/mcp/test/disposable-state-root.preview.test.ts` (separate file, so main's hoisted spawn mock does not affect it), together with its fixture `packages/mcp/test/fixtures/disposable-state-root.mjs`; both suites run in `test:mcp`. Runtime `src/**` is unchanged.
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
| #259 filter geometry x4 | SPEC-DRIFT (assertion); UI meets contract | Historical: the earlier hosted artifact recorded `labelBottom = null` for all 28 control rows. The intra-cell grouping (585919a) and the inventory type filter (spec:954) were assertion defects. The spec now resolves each control's own visible label (aria-labelledby, then control.labels, then the cell legend), asserts the real gap to the declared layout gap and left alignment, and records the label and gap values per control. The offset between the toggle cell and the Name cell (64/64/104/124 px) is explained layout, not a defect: caption-height delta + own Value label 20px + row gap 4px (Approved-Name 64 = 40 + 20 + 4 at 1440; 104 = 80 + 20 + 4 at 390 en; 124 = 100 + 20 + 4 at 390 cs). Hosted measurement: all 28 own labels non-null (12 legend / 12 wrapping / 4 aria), 7/7 per case, gap residual <= 0.5px, x-alignment residual 0. |
| #291 typography x2 | SPEC-DRIFT (locator defect) | Introduced in c8fab440 (spec:656): `name: 'Status', exact: true` cannot match the contextual caption "Status of the worker across all current organizational assignments". Expected plain-header count 3 stays; the UI is correct. Defect found in hosted run 49070939055 attempt 2 on c8fab440 (conclusion: failure), job 150951665586, artifact 16660172098 (sha256 8be66360...eb140c); this run is where the defect was found, not the proof. Proof of the RESOLVED verdict: the `bb5ca668` receipt in Final closure below. |

Paging boundary at 200% text (`paging: 200% text boundary`): host measurement receipt (176 samples, en/cs x pages 900/1000, 32px root): last collapsed viewport 1279 (3 controls), first full viewport 1280 (9 for page 900, 7 for page 1000); list-footer content box 30rem (`ui/src/data-table/list-page.tsx:75`). Cases 1110/1231/1233 are kept; 1279 and 1280 are added and the boundary is 1280 (the earlier derived 1272 was wrong).

#259 geometry assertion: expected label sources are legend x3, wrapping text x3, aria-labelledby x1; the gap under the own label must equal the declared layout gap within 1px; same-row alignment compares different cells only. Closure is recorded below; the frozen baseline 12/16/6 above is not edited.

## Final closure per case

Current closure of these six cases (the frozen baseline 12/16/6 above is historical and stays unchanged). Locator, different-cell grouping and INPUT-only type filter fixed in 9339e13f; bb5ca668 adds the completed own-label/gap/Approved assertions and is the hosted-proof head.

Receipt: head `bb5ca668`, hosted `check` run 49084526934, artifact 16664478860 `list-v2-acceptance-1`, ZIP sha256 `6bbe24902ebc7d636ac61dc07e75e0d2741246e6263e77c23cb14a2b52d1119d`; test merge `75cfe140` has 0 changed files against `bb5ca668`. All 276 cases passed, previous titles preserved.

- #291 comfortable: RESOLVED, SPEC-DRIFT (locator defect from c8fab440); fix 9339e13f; proof bb5ca668, run 49084526934. Groups 80/10/10/7/3, text 12px/17.76px.
- #291 compact: RESOLVED, SPEC-DRIFT (locator defect from c8fab440); fix 9339e13f; proof bb5ca668, run 49084526934. Groups 80/10/10/7/3, text 12px/17.76px.
- #259 1440 en: RESOLVED, SPEC-DRIFT (assertion defects from 585919a/c8fab440), UI meets contract; fix 9339e13f; proof bb5ca668, run 49084526934. 7/7 own labels; Approved-Name 64 = 40 + 20 + 4.
- #259 1440 cs: RESOLVED, SPEC-DRIFT (assertion defects from 585919a/c8fab440), UI meets contract; fix 9339e13f; proof bb5ca668, run 49084526934. 7/7 own labels; Approved-Name 64 = 40 + 20 + 4.
- #259 390 en: RESOLVED, SPEC-DRIFT (assertion defects from 585919a/c8fab440), UI meets contract; fix 9339e13f; proof bb5ca668, run 49084526934. 7/7 own labels; Approved-Name 104 = 80 + 20 + 4.
- #259 390 cs: RESOLVED, SPEC-DRIFT (assertion defects from 585919a/c8fab440), UI meets contract; fix 9339e13f; proof bb5ca668, run 49084526934. 7/7 own labels; Approved-Name 124 = 100 + 20 + 4.

No UNRESOLVED case remains. The new-head public scan and remaining CI are still required.

## Verification

Run locally: `bun run lint`, `tsc --noEmit -p packages/frontend-console`, and `playwright test --list -c playwright.list-v2.config.ts` (268 tests load). Browser acceptance (`test:list-v2-acceptance`), `test:mcp`, sdk-pack, boundary and the public scan are delegated to the hosted `check` job on the exact head.

Refs #315 #317 #362 #367 #380 #381 #384
