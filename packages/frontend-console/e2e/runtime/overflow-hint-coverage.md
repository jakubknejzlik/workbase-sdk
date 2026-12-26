# Deterministic overflow coverage (#439)

The matrix runs **64 pinned fixture cases**: 4 pages × 4 widths × 2 locales ×
2 separate fixture organizations. This is **56 distinct page/width/locale/state combinations**,
not all 64 requested combinations: 8 overflow combinations are unreachable on the
settings pages without adding product columns or changing layout.

Each test selects its expectation statically, asserts the measured state first,
and then checks visibility/style/accessibility/locale/contrast. Measurement never selects
the assertion branch. Every test emits exactly one coverage JSON line and attaches
region dimensions; overflowing hints also attach computed styles. Product code,
CSS, locales, and existing acceptance assertions remain unchanged.

## Fixtures and expectations

`overflow-narrow` has one short specimen, the required owner membership, and one
short audit entry. The generated list and dashboard table use one data column.
For Members/Audit the test uses the normal Columns UI to hide optional columns,
leaving identity + actions / time. This uses the product's supported display state;
no DOM, CSS, or storage is overridden. Choices are in-memory and reset in every
fresh browser context (`use-settings-list-display.tsx:8-17`).

`overflow-wide` has one specimen with eight data columns, 400-character long
values, an additional long member name/email, and a long audit operation/value.
It retains every default settings column. Both fixture organizations use ordinary SDK
configuration and real local D1/KV data. There is no request mocking, DOM replacement,
table/container CSS override, or viewport substitution. The test-only Worker chooses
the matching config by organization; config objects do not share dashboard pages.

Each cell below applies independently to **EN and CS**. N = pinned `none`;
O = pinned `overflow`; entries show **narrow / wide**.

| Page | 1440 | 1280 | 900 | 390 |
| --- | --- | --- | --- | --- |
| Generated list | N / O | N / O | N / O | N / O |
| Dashboard | N / O | N / O | N / O | N / O |
| Members | N / N | N / N | N / O | N / O |
| Audit | N / N | N / N | N / O | N / O |

List tracks: narrow selection 40 + identity 184 + actions 72 = **296 px**;
wide selection 40 + identity 224 + seven fields × 160 + actions 72 = **1456 px**.
Dashboard tracks: narrow **224 px**; wide 224 + seven fields × 160 = **1344 px**.
These are configured columns, not modified CSS widths. At 390 the narrow list and
dashboard fit (358/358 and 322/322); their wide variants exceed even 1440's content
region (1456/1152 and 1344/1108).

Settings narrow tracks: Members identity 224 + actions 72 = **296 px**;
Audit time = **224 px**. Both fit at 390 (358/358) and 900 (618/618).
With every column visible, even minimal row data still overflows at 390 and 900;
UI column selection is necessary for the narrow state, not just shorter values.

## Port verification on the port head

All 64 cells were re-measured on the port head with a freshly built local console.
Compared with the earlier head, **zero cells changed reachability and zero region
scrollWidth/clientWidth pairs changed**. Both locales have identical dimensions.
The eight unreachable overflow states and the 24 overflow / 40 none split remain.
No selector, class-name, locale-text, or fixture adaptation was needed. The spec
and four runtime TypeScript files are identical to the prepared the earlier head patch.

The product delta moves the page-size selector into the footer controls and changes
its option labels (`packages/ui/src/data-table/list-page.tsx:100-119`,
`packages/frontend-console/src/locales/en.json:373`,
`packages/frontend-console/src/locales/cs.json:379`). It does not change table
tracks, hint selectors, hint text, or the background rule
(`packages/frontend-console/src/styles.css:185-186`, unchanged between heads).
The existing package.json:35 acceptance-to-overflow chain is retained exactly once;
package.json therefore has no diff in this port.

Measured scrollWidth/clientWidth below applies separately to EN and CS; entries
show narrow / wide. The measurement artifact contains all 64 records, including
column sizes and classes.

| Page | 1440 | 1280 | 900 | 390 |
| --- | --- | --- | --- | --- |
| Generated list | 1158/1158 / 1456/1152 | 998/998 / 1456/992 | 618/618 / 1456/612 | 358/358 / 1456/352 |
| Members | 1158/1158 / 1158/1158 | 998/998 / 998/998 | 618/618 / 776/612 | 358/358 / 776/352 |
| Audit | 1158/1158 / 1158/1158 | 998/998 / 998/998 | 618/618 / 864/612 | 358/358 / 864/352 |
| Dashboard | 1114/1114 / 1344/1108 | 954/954 / 1344/948 | 574/574 / 1344/568 | 322/322 / 1344/316 |

## Precisely unreachable settings states

**Overflow at 1440/1280 is impossible with any row-data fixture and all available
settings columns visible.** Members has identity 224 + status 160 + role 160 +
details 160 + actions 72 = **776 px**. Audit has time 224 + actor/action/resource/
details each 160 = **864 px**. Neither page has additional configurable columns.
Their full table tracks fit below the 1158/998 px client regions. Fixed table
layout fills the available width; cell contents wrap or are clipped and cannot
widen the scroll region, even with longer values. Hiding columns
only makes the table narrower, so cannot produce the missing overflow state.

Full-column measurements, identical in EN and CS (scrollWidth/clientWidth):

| Page | 1440 | 1280 | 900 | 390 |
| --- | --- | --- | --- | --- |
| Members | 1158/1158 | 998/998 | 776/612 | 776/352 |
| Audit | 1158/1158 | 998/998 | 864/612 | 864/352 |

Product source evidence (line numbers on detached the port head):

- `packages/frontend-console/src/members.tsx:107-114`: the complete column set;
  identity wraps anywhere; status/role wrap. Actions remain pinned.
- `packages/frontend-console/src/audit.tsx:52-63`: the complete five-column set.
- `packages/frontend-console/src/use-settings-list-display.tsx:12-43`: fixed first
  column plus optional display columns; arrange only filters/reorders this set.
- `packages/ui/src/data-table/DataTable.tsx:49-58`: static w-56/w-40/w-18 tracks
  and the list's special selection/identity/actions layout; `:73` uses w-full.
- `packages/ui/src/vendor/tiketo/components/data-table/DataTableContent.tsx:57-63`:
  table-fixed and explicit colgroup; `:75` applies the same classes to headers.
- `packages/ui/src/data-table/presentation.tsx:16-23`: column width classes shared
  by colgroup/header/cells.
- `packages/ui/src/vendor/tiketo/components/ui/table.tsx:80-86`: cells are
  overflow-hidden, so long child contents cannot extend the scroll region.
- `packages/frontend-console/src/dashboard.tsx:28-36`: ordinary widget column
  configuration becomes w-56 then w-40 tracks; values wrap with break-words.
- `packages/frontend-console/src/styles.css:180-183`: overflowing regions reserve
  3 px at each edge (618 → 612 at 900 after the hint appears).

Missing combinations: **Members/Audit × 1440/1280 × EN/CS lack overflow (8)**.
Wide-fixture cases in those cells are explicitly pinned to the reachable none
state. Names, logged expectations, and this document disclose the limitation.

The former 16 mandatory cases are removed: their per-page/per-locale positive
state at 390 and negative state at 2400 are represented by pinned cases (negative
settings state at 1440/1280). The additional 2400 viewport adds no state coverage.
Final counts: **64 fixture tests, 24 overflow + 40 none**; **56 distinct states
reached, 8 unavailable**. The package.json script chain runs this suite after the
existing List v2 acceptance suite in check; no CI workflow is changed.

## Local validation of the port

- `bun run test:overflow-hint`: **64 passed, 0 failed** (24 overflow, 40 none).
- Negative mutation: remove only the compiled `.list-v2-overflow-hint` background
  declaration; **all 24 overflow cases fail on backgroundColor**, all 40 none
  cases pass. Both source and compiled CSS compare byte-for-byte with saved copies
  after restoration (byte comparison identical). No test injects or overrides CSS.
- `bun run lint`, `bun run typecheck`, and a separate runtime-fixture typecheck pass.
- `bun run check:ci-invariants` stops before checks: missing
  `WORKBASE_PRIVATE_TERMS`. The full `console:build` has the same prerequisite;
  browser validation uses a fresh direct Vite build with routes, current locales,
  and local build metadata. This is local evidence, not the hosted `check` proof.
