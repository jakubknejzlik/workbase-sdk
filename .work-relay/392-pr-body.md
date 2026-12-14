Adds a bounded two-stack `detail.sections` variant (`stacks`, `weights`, optional `stackedOrder`).

- `stackedOrder` may interleave stacks. Cards are direct children of one grid in canonical order, so DOM, Tab and narrow reading order are identical in both modes; wide mode places cards in explicit columns with measured row spans (independent vertical flow). No CSS `order`, no reparenting.
- Tests: schema/validation, planner, projection, and a DOM-order test in both modes.

Not done / not verified: the 640px collapse threshold is provisional (not justified against reference widths); rendered EN/CS comparisons at 1440/1280/900/390, reference card-area width measurements, keyboard/focus capture at 390, independent visual review, and the full local CI mirror (private-terms env is unavailable locally). These remain open, so this is `Refs #392`.

Refs #392
