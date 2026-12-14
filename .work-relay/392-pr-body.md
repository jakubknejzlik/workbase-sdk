Adds a bounded two-stack `detail.sections` variant (`stacks`, `weights`, optional `stackedOrder`).

- `stackedOrder` may interleave stacks. Cards are direct children of one grid in canonical order, so DOM, Tab and narrow reading order are identical in both modes; wide mode places cards in explicit columns with measured row spans (independent vertical flow). No CSS `order`, no reparenting.
- Collapse: `TWO_STACK_MIN_WIDTH = 904`, measured on the section's own `clientWidth` (card area, not the viewport), wide at equality. Value per maintainer decision, based on static source analysis of the reference card areas; it is not re-measured from renders here.

## Tests
- Schema/validation and planner tests (`packages/console-generated/test/detail-layout.test.ts`), including empty-but-authorized cards kept once, append order, and weight pruning.
- Projection cases added to `packages/core/test/console-model.test.ts` (second-stack-only survival keeps its weight and prunes `stackedOrder`; interleaved order; unspecified cards; all-denied; relation/list-bind revocation via the live field grant).
- `packages/frontend-console/test/detail-two-stacks.test.tsx` (jsdom): DOM and Tab order narrow/wide for interleaved order; 904 threshold at equality and one pixel below; the same focused input keeps focus, typed value and DOM order across simulated resizes (1440/1280/900/390/1000); byte-identical markup for existing `fields`/`row` sections and for omitted `sections`.

## Not done / not verified (so this is `Refs #392`)
- Core Vitest could not run in the author sandbox (`listen EPERM`); the new core projection cases are unverified locally and rely on CI. The permission matrix (`detailPermissionCases`) independently denies information field, conditional operand, relation read/id/bind/through, list bind and application access.
- Real-browser rendering is reserved for the operator's integration browser run, so the render/measurement/visual-review ACs stay open and the PR stays draft. Not run here: EN/CS comparisons at 1440/1280/900/390, actual card-area width/ratio/gap measurements from the member and pass detail references, and independent visual review were not run. The 390 DOM/Tab/focus evidence is jsdom only.
- The ResizeObserver height-measurement code is unchanged; only its focus/DOM stability across simulated resizes is now tested (jsdom does not lay out, so real layout stability is unchecked).
- Full local CI mirror was not run.

Refs #392
