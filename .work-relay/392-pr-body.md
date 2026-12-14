Adds a bounded two-stack `detail.sections` variant (`stacks`, `weights`, optional `stackedOrder`).

- `stackedOrder` keeps each stack contiguous, so one DOM sequence serves narrow reading order, Tab order and wide mode (the stack containers appear in DOM in that order and are placed in explicit grid columns, with no CSS `order`).
- Fix: `react-dom` declared as a `console-generated` dependency (it was imported without being declared, which broke the console build).
- Tests: schema/validation, planner, projection, and a DOM-order test in both modes.

Not done / not verified: rendered EN/CS comparisons at 1440/1280/900/390, reference card-area width measurements, keyboard/focus capture at 390, independent visual review, and the full local CI mirror (private-terms env is unavailable locally). These remain open, so this is `Refs #392`.

Refs #392
