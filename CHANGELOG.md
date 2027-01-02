# Changelog

## Unreleased

## 0.9.0 — 2027-01-02

Minor release of `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. It adds features on top of 0.8.0, so it is not a patch.

### Changed

- `ref_equality` and `ref_immutable` are now also enforced by the SDK, in the same
  D1 batch as the write and on the same write paths as the field rules below. The
  database triggers and snapshot table are unchanged, and so are
  `422 ref_equality_mismatch`, `409 ref_immutable` and `detail.constraintId`.
  `findEntityRuleViolations(db, config)` also lists stored `ref_equality`
  mismatches; `ref_immutable` describes a change and cannot be verified from stored
  data. Only writes to entities with these constraints add D1 statements. See
  [relation constraints](packages/core/src/schema/README.md#relation-constraints-on-every-write).
  (PR #516)
- Declared `enum`, `bool`, `min` and entity `checks` are now enforced by the SDK on
  the stored rows of every SDK write (CRUD, imports, data MCP, commands, record
  actions, workflows, local seed), in the same D1 batch as the write. A refusal by
  this SDK check is `409 constraint_conflict` with `detail: { entity, rule }`. While
  a database `CHECK` exists, it refuses first and the response has no `detail`. CRUD
  input validation still answers `400 validation_error` for a single invalid value.
  New read-only
  `findEntityRuleViolations(db, config)` lists stored rows that break a rule.
  Database `CHECK` constraints are unchanged. In a table that has no such `CHECK`, a
  stored row that already breaks a rule now refuses every SDK update until it is
  repaired; list such rows before upgrading. A write to an entity with such rules
  adds one or two D1 statements. The `GuardedStatement` type has a new
  execution-owned `ruleGuard` property; a plan that supplies it is refused. See
  [field rules and checks](packages/core/src/schema/README.md#field-rules-and-checks-on-every-write). (PR #510)
- Entity tables, columns and indexes are generated with
  ts-query 0.21.0 (was 0.16.1). `schema.lock.json`, released migrations and
  triggers do not change. Generated SQL differs in three ways:
  - names are quoted with backticks;
  - `id` of an entity table is `NOT NULL`. Existing tables keep their nullable
    `id`: they are not reported as drifted and need no rebuild. When a table is
    rebuilt for another reason, a row with a `NULL` `id` (possible only through
    hand-written SQL) makes the migration fail without changing data;
  - code or tests that match the generated SQL as text must expect the new
    quoting and spacing. (PR #512)
- The ts-query update also changes the result of these exported `Fn` helpers on
  SQLite/D1, including in `computed` fields and queries (PR #512). Check every use
  before upgrading:
  - `Fn.divide` no longer truncates integers: `7 / 2` is `3.5`, it was `3`.
    `Fn.priceCurrentAndPreviousDiffField` divides the same way: for `7` and `2` it
    returns `2.5`, it was `2`;
  - `Fn.substring` refuses a start of `0` and a negative length when the SQL is
    rendered; in a `computed` field the query fails with `query_invalid`. Count the
    start from `1`: `Fn.substring('title', 0, 3)` returned two characters, which is
    now `Fn.substring('title', 1, 2)`;
  - `Fn.year` and `Fn.month` return integers, not text, in SQL that an application
    renders itself: March is `3`, it was `'03'`. `computed` fields already returned
    integers. Both helpers read the stored UTC value and no longer convert it to the
    time zone of the process, which makes no difference on D1, because it runs in UTC.
    For local time elsewhere, wrap the field: `Q.expr('FN(["DATETIME","start","!!!\\"localtime\\""])')`;
  - `Fn.dateAdd` by months or years stops at the end of a shorter month: 31 January
    plus one month is 28 February, it was 3 March;
  - `Fn.dateDiff(unit, start, end)` with `year`, `hour`, `minute` or `second` returned
    the start year minus the end year. It is now end minus start in the requested
    unit. `week` and `quarter` gave the same wrong result and now throw
    `Invalid DATEDIFF unit`;
  - a `computed` field built with any of these six `Fn.dateDiff` units was accepted
    and is now refused when the configuration loads. `day` and `month` were already
    refused. On D1, `Fn.subtract(Fn.year('start'), Fn.year('end'))` gives the previous
    result, and swapping the two operands gives the number of calendar years.
- `Q.insert(...).values([...])` with several rows now matches values to columns by key.
  Before, a row with its keys in another order than the first row had its values
  stored in the wrong columns. Rows with different sets of keys now throw when the SQL
  is rendered: fill in the missing values, or insert such rows separately. (PR #512)
- `Q.deserialize` with `allowRaw: false` now accepts a serialized `Q.null()`. Other raw
  SQL is still refused. (PR #512)
- `renderColumn` and `renderTable` from `@workbasehq/core/migrations/schema` accept
  only the SQL that entity fields produce: types `TEXT`, `INTEGER` and `REAL`, literal
  defaults, and `IN`, minimum and (tables only) two-column `CHECK` conditions. Other
  values in a hand-built `ColumnSpec`, such as `CURRENT_TIMESTAMP`, `BLOB` or a custom `CHECK`
  expression, now throw. Write that SQL directly in a migration. Entity definitions
  are not affected. (PR #512)

### Added

- From ts-query 0.21.0 (PR #512), for SQL that an application builds itself:
  - `Q` gains `createIndex`, `dropIndex` and more `show*` schema queries;
    `describeTable`, `showTables` and `showColumns` now work on SQLite.
    `truncateTable` and `showSchemas` are not supported on SQLite;
  - `Q.createTable` supports composite primary keys, unique, foreign key and check
    constraints, automatic integer ids, collations, generated columns, bounded
    strings (SQLite does not enforce the length) and `WITHOUT ROWID`.
    `addColumn` accepts collations, virtual generated columns, references and checks.
    Changing a column or a constraint of an existing table is refused on SQLite;
  - table definitions gain `toSQLStatements` and getters for their constraints;
  - `Cond.like`, `notLike`, `ilike` and `notIlike` accept an `escape` option;
  - `Fn.dateDiff` with `day` and `month` works on SQLite: calendar days and whole
    elapsed months. `computed` fields still refuse it.
- V3 console: `entityListPage` accepts `filters` and `views`. Users filter a list
  by `enum`, `ref`, `bool`, `datetime` and number fields, switch configured views
  (including ones for the signed-in person and dates relative to today) and
  remove applied filters. View, filters, search and sort live in the URL.
  `check:ui` validates the declarations. Lists without them are unchanged and no
  migration is needed. (PR #515)
  - A `me` view is offered only to a role that can read its own `users` record.
  - `/console/ui` exports the types `ViewDefinition` and `ViewCondition`,
    `createClient` gains `linked`, and `client.list` and `useList` accept other
    conditions and can count a filtered list. A hand-written mock typed as the
    exported `Client` must add `linked`.

## 0.8.0 — 2027-01-02

Minor release of `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. It adds features on top of 0.7.0, so it is not a patch.

### Fixed

- Instance configuration: an access rule whose `where` is an empty value other than
  `{}`, such as `[]`, is rejected again. 0.7.0 accepted it. `{}` still matches
  every row. (PR #504)

### Added

- V3 console: a list is a table with aligned columns following the List v2 pattern,
  sorts by clicking a column header, and has numbered pages with the exact total.
  Narrow screens keep stacked rows. Search, sort, direction, page and page size
  live in the URL, and **Back** from a record returns to the same list. The
  `related` card uses the same rows. Existing `entityListPage` definitions need no
  change. (PR #509)
  - The list offers sorting only by its own columns; a saved link that sorted by
    another field shows the default order.
  - `ViewProps` gains an optional `location`, `client.list(...).load` accepts
    `page` and `limit`, and `/console/ui` exports `parseSearch`, which the
    generated routes now use.
  - Code that calls `client.list(...).load` itself: without a `where` argument,
    `sort` on a reference field that has a display field now orders by the displayed
    label. 0.7.0 ordered by the stored identifier. Code that needs the identifier
    order must send its own `/query` list request with `orderBy` and no `label`.
  - Code that calls `useList` itself: without a `where` argument it keeps returning
    the previous rows until the new ones arrive, and the result has a new required
    `stale: boolean` that is true meanwhile. A hand-written mock typed as the return
    value of `useList` must add `stale`.

### Changed

- The SDK statements that write `webhook_deliveries`, `audit_outbox`,
  `email_outbox` and `_ops_relay_run` now add the `operational_history` entry
  themselves when the matching database trigger is missing. While the triggers
  exist they keep writing it, so nothing is duplicated. History entries and the
  operations API are unchanged, and no migration is needed. The exported
  `outboxStatement` takes an optional fourth argument, the instance config; pass
  it so that the new audit row keeps its history once the triggers are removed.
  (PR #507)
- V3 console: **Back** on a detail is an arrow next to the page title instead of a
  separate button above the panel. Its accessible name is unchanged. (PR #505)

## 0.7.0 — 2027-01-02

Minor release of `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. It adds features on top of 0.6.2, so it is not a patch.

### Fixed

- V3 console: the list shows the total number of matching records (`includeTotal`),
  or "At least N" when the server cannot count them within its query limits. (PR #487)
- V3 console: navigation keeps the order of `ui/nav.ts` instead of sorting by path.
  (PR #487)
- V3 console: a list page no longer shows **Back** to itself. (PR #487)
- V3 console: a create or update refused with 403 keeps the draft and says that the
  change is not allowed; capabilities are still reloaded and lost access still
  closes the page. (PR #487)

### Added

- V3 console: the `related` layout node lists, on a detail page, the records of
  another entity whose `ref` field points to the current record, with load more
  and a create form that has the reference filled in. The exported `Node` type has
  a new `related` member; code that switches over every node kind must handle it.
  The exported `Client` type has a new required method
  `choice(entity, display, id, signal): Promise<RecordData | null>`. Code that only
  calls `createClient()` needs no change; a hand-written adapter or test double typed
  as `Client` must add it or delegate to `createClient().choice`. (PR #491)
- `ListData` and `useList` gain `total`; `onAuthorizationFailure` receives a second
  `write` argument for refused record writes. (PR #487)
- The value returned by `useList` also has a required `refused: boolean`, true when the
  user may not read the list. Code that only reads the result needs no change; a
  hand-written mock typed as the return value of `useList` must add `total` and
  `refused`. (PR #487, PR #491)
- `check:access` and `access:lock` warn, with file and line, about a `create`,
  `update` or `delete` rule that can never match because a related entity does not
  allow the same operation for the role. Grants, lock files and exit codes are
  unchanged. (PR #490)
- `local:mail` adds an `accept_url` to a pending invitation message, so a second
  person can be invited and tried locally. An existing Instance gets it by passing
  its configuration in `scripts/local.ts`: `readLocalMail(env, email, config)`.
  (PR #492)

### Changed

- V3 console: shows `datetime`, `int`, `float` and `bool` values in the format
  of the active language, edits `datetime` in the browser's time zone, uses a
  checkbox for `bool` and a multi-line input for long `text`, and no longer
  resends an untouched value with surrounding whitespace. Stored values and API
  contracts are unchanged. (PR #488)
- A Worker that has been idle answers its first request sooner. Access rules now
  share one filter grammar instead of building it per rule, which dominated startup
  of Instances with many entities, roles and relations. `console-model` and
  `/query` reuse the query grammar between requests. Responses are unchanged.
  (PR #494)

## 0.6.2 — 2027-01-02

- Page header buttons are larger than the reference on mobile (PR #486)

## 0.6.1 — 2027-01-02

- Final parity differences: checkbox border, filter panel, mobile toolbar text, list error state (PR #478)

## 0.6.0 — 2027-01-01

Minor release of `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. It adds features on top of 0.5.0, so it is not a patch.

### Fixed

- List views no longer make ordinary filters and searches fail with
  `query_too_expensive`. Cost limits now apply separately to the page and to the
  total, not to their sum with every view count. A view count that does not fit
  is left out of `viewTotals` instead of failing the request, so clients must not
  assume an entry for every readable view. (PR #474)
- Console copy: a field or relation without a description no longer shows its raw
  key, a failed save says that the action could not be completed and scrolls into
  view, the edit dialog names one record, and breadcrumbs shorten IDs like the
  lists do. (PR #475)
- The access filter lines up with the other toolbar controls, and import rows wrap
  between words. (PR #470)
- Keyboard focus stays in place after the import's closing refresh. (PR #462)

### Added

- The standalone template starts locally with sample data and real magic-link
  sign-in: `bun run local:setup`, `local:mail` and `local:owner`, with the
  Instance seed in `seed.ts`. The new `@workbasehq/core/local` export backs these
  commands and refuses a remote D1 binding. (PR #466)
- Existing Instances do not get these files automatically. Copy `seed.ts`,
  `scripts/local.ts` and the three `local:*` scripts from a fresh
  `workbase init`, and add `seed.ts` to `tsconfig.json`.
- The V3 console edits and shows `ref` fields: a searchable picker in create and
  edit forms, the referenced record's `displayField` in detail and list, and a
  link to the referenced detail page. A reference the user may not read shows
  "Unavailable". (PR #472)
- `Client.labels()` and `choices()`, a `labels` argument for `list()` and
  `useList()`, and a hidden-fields argument for `diff()`. Manifest fields of
  references carry `refDisplay`; regenerate with `consoleUI()`. (PR #472)

### Changed

- The SDK write paths now create the organization scope row and expire stale
  pending invitations themselves, in the same batch as the insert. The database
  triggers that did this stay in place and are still required; a later release
  drops them. No action or migration is needed. (PR #465)
- The console model now includes the caption (`field_*`) of a `sensitive` field for
  every role that can read, create or update that field. Help text and option
  values still require the `literals` authority. Do not put confidential text in
  field captions. (PR #475)
- A related-record card without its own caption is named after its reference field
  or target entity. Cards that share a target entity add the reference field, for
  example "Orders (Reviewer)". (PR #475)
- SDK maintainers: a scheduled workflow prepares one patch release PR. Merging a
  release PR creates the tag and starts publication once the push CI of the merge
  commit is green. Consumers need no action. (PR #463)

## 0.5.0 — 2026-12-31

Minor release of `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. It adds features on top of 0.4.2, so it is not a patch.

### Added

- Import records from CSV in the console: map fields, review every change, then
  save row by row. (PR #416, #418, #420)
- Export the current list view or the selected rows to CSV and XLSX. Off by
  default; a list enables it with `export: true`. (PR #417, #418)
- Page actions, a detail primary action, two-stack detail layouts, collapsed
  form sections and widget drilldowns in the console configuration. All are
  optional. (PR #388, #416, #420)
- MCP tools `list_docs`, `read_doc` and `capabilities`, and a separate stdio
  server for agent feedback, started with `workbase-mcp feedback`. (PR #388)

### Changed

- `@workbasehq/plugins/console/ui/react` now loads the console stylesheet and
  the bundled font automatically. Existing imports of
  `@workbasehq/plugins/console/ui/styles.css` still work. (PR #419)
- **Action for hosts that serve `/invitation`:** import
  `@workbasehq/plugins/console/ui/react` statically, before any console-styled
  content renders. A dynamic import after that content is not supported, because
  a font request could send the invitation URL as its Referer. See
  [Default visual foundation](packages/plugins/console/ui/README.md#default-visual-foundation).
  (PR #419)
- The list toolbar has one View panel for columns, density and saved views.
  (PR #407, #445)
- List controls, header alignment, tabs, badges, sidebar, footer and the
  horizontal-scroll hint follow the shared reference. (PR #436, #440, #446,
  #453)

### Fixed

- Upgrade ts-query to 0.16.1, which fixes a SQL injection in string values
  (GHSA-3rf4-m5r7-f72c). (PR #442)
- Treat a filter on a field that shares its name with a relation by the type of
  its value, so scalar and reference filters no longer collide. (PR #388)
- Keep list queries with a total within the query budget by reading only the
  columns they need. (PR #388)
- Keep the relation reads of a record detail within the query budget. (PR #437)
- Keep an open draft in the list access dialog when the console model
  refreshes. (PR #398)
- Resolve a relative `WORKBASE_MCP_STATE_ROOT` once. (PR #387)
- Keep migration batches with deferred foreign keys in their own file, so a
  disposable check cannot hide a violation. (PR #454)
- Remove a duplicate `record` locale key. (PR #390)

## 0.4.2 — 2026-11-25

Patch candidate for `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. Publication awaits release-head hosted CI, independent
review and fresh rendered evidence.

- Gate read-only row-access lists, tabs and filters on read authorization while
  keeping invitation creation separately authorized. (PR #338, issue #321)
- Configure operator-owned GitHub targets for verified stdio MCP submissions,
  with token-file or GitHub App credentials and existing submission safeguards.
  (PR #335, issue #325)
- Render explicitly configured, authorized metadata list cells while preserving
  user-declared hiding and grant/masking checks across cache refreshes.
  (PR #337, issue #336)
- Establish the A1 shared visual foundation with bundled local Alata, its OFL
  license and notices, shared typography/tokens and font integrity checks.
  Shell, toolbar and Columns parity follow separately. (PR #331, issue #315)
- Persist list column visibility and density in account/instance-scoped browser
  preferences and clear only the verified account on logout. (PR #287)
- Require instance-local SDK module origins during MCP initialization.
  (PR #313, issue #183 slice A)
- Preserve shared form registrations, initial defaults, drafts and write-version
  baselines across capability refreshes; retain mutation safety and validate
  complete membership reads before writes. (PR #320, issue #162)

The complete preview merge also retains the original integration history of
0.4.1 fixes and its release-head synchronization (PR #330); those are not new
0.4.2 changes. No query budget or limit is raised.

## 0.4.1 — 2026-11-24

Patch release for `@workbasehq/core`, `@workbasehq/plugins` and
`@workbasehq/mcp`. Existing 0.4.0 consumer configurations remain compatible.
Publication awaits release-head hosted CI and independent review.

- Resolve query ORDER BY output aliases according to their wire role. (#286)
- Clarify invitation acceptance copy for new accounts. (#289)
- Use the shared compact application-access control in record details, including
  safe reload/error handling. (#290)
- Make list header/cell typography consistent, allow visible-column reordering
  from Columns, and keep Saved views in a compact settings menu. (#291–#293)
- Wrap list toolbar controls by available space and align generated columns by
  field type. (#294, #295)
- Resolve dashboard captions from authorized enumLabels while preserving literal
  labels and missing/partial translation fallbacks for 0.4.0 consumers. (#298)
- Isolate dashboard widget query failures so other widgets keep rendering. A
  widget whose query exceeds the cost budget still returns no data; it shows a
  localized explanation, while the machine code stays in JSON. Consumer reference
  columns stay omitted; no budget or limit was raised. (#301)
- Render zero stat values as data and keep empty stat cards at a stable height.
  (#302)
- Link eligible dashboard primary records to their details when the consumer
  explicitly selects id and grants permit access; preserve reference targets and
  keyboard navigation. (#303)
- Render dashboard tables with the shared list table, matching header/body column
  tracks at desktop and narrow widths. (#304)
- Document the SDK UI definition of done and shared List v2 pattern. (#285)

## 0.4.0 — 2026-11-19

Pre-1.0 minor release with a canonical list wire contract and numbered root-list
pagination. See [migration notes](docs/sdk/migration-0.4.0.md) and the
[validated Workers example](packages/core/examples/list-v2-workers.ts).
Publication is pending green release-PR CI and review.

- Add List config v2: canonical columns, built-in cells, secondary text, filter
  placement/operator configuration, row-access controls and configured views.
  Authoring column/filter strings remain compatible. (#237)
- Add bounded offset paging, exact authorized totals and shared view predicates/tab
  counts to `POST /query`; retain signed query cursors and reject mixed paging.
  Default `maxOffset` is 10,000. (#238, #243, #244)
- Add independent staged filter panels, exact relation IDs, selected-ID
  reconciliation and fresh authority checks. (#239, #241)
- Compose root lists with numbered pages, exact counts and confirmed filter state;
  refresh saved-view menus, column visibility, access wording, actor/org teardown,
  built-in renderers and instance-zone calendar behavior. (#246, #248, #251)
- Add local List v2 acceptance harness and acceptance fixes, including query retry
  recovery and compound-sort saved-view persistence. (#252, #253, #254)
- Polish List v2 density, typography and surfaces, responsive control/footer
  grouping and scroll hints, and localized loading, empty and error states.
  Extend responsive and held-state acceptance coverage. (#257)
- Align List v2 filter controls and toolbar labels, preserve pagination focus-ring
  scroll room, keep narrow page-size controls visible, and reveal focused or
  selected view tabs. (#260, #264, #268, #267)
- Bound MCP CI worker resources, require acceptance stylesheet readiness while
  retaining preview 500 failures, budget 90 minutes for the full SDK pipeline,
  and use real piped stdio in the runtime startup probe. (#270, #272, #274, #276)
- Honor caller temp paths in the List v2 acceptance harness. (#279)
- Pin Wrangler exactly to 4.129.1 for List v2 proxy recovery and remove the
  older Wrangler patch. (#280)
- Add typed composite/partial unique, cross-relation equality and referenced-relation
  immutability constraints; MCP editing and console unique-conflict feedback.
  (#214, #218, #245, #247, #249)
- Publish V3 locale/caption presentation forms, bind presentation validation and
  freshness to exact input bytes, and contain responsive headers/saved views.
  (#195, #197, #213, #215)
- Replace public origin input with validated `publicHostname`. (#203)
- Add typed fresh-composition planning, proposal/promotion, initial role/access
  graph selection and attested server-managed local targets. (#227, #226, #228, #229)
- Refresh detail-action availability and transport contracts. (#240, #242)
- Ignore staged console assets to preserve clean source provenance. (#223)

Included integration PRs (first-parent history since the 0.3.1 main release):
#203, #197, #213, #195, #215, #214, #223, #227, #226, #228, #229,
#237, #239, #238, #240, #242, #243, #241, #218, #244, #246, #245,
#247, #248, #252, #251, #253, #249, #254, #257, #260, #264, #268,
#270, #272, #274, #276, #267, #279, #280.

## 0.3.1 — 2026-11-18

- Fix packaged console assets to pass provisioning: `build-meta.json` `sha` now
  equals `consoleArtifactsSHA`, HTML carries the matching build stamp, and
  `sourceCommit` records the source revision separately. (#216)

## 0.3.0 — 2026-11-17

V3 integration release (PR #30): V3 manifest/layouts and
dictionaries, registered record actions, Application access card, instance auth
shell with SHA reload, committed OpenAPI 3.1 spec, V3 standalone template with
instance-owned Vite console, MCP composition/initialization of fresh V3
instances (role sets, owner roles, display names), versioned schema locks,
operator-provisioned organizations, dev mailbox sidecar and `workbase ops` MCP
server, and personal saved list views.

- Members appears in Settings navigation for roles authorized to read members
  when the console falls back to the default registry; member-role denial and
  malformed roles stay denied. (#171, PR #174)
- Copied invitation links require sign-in before acceptance: anonymous visitors
  see only a minimal invitation screen with "Sign in to accept", recipient-only
  metadata is returned after verification, and delivered e-mail links with a
  valid proof keep the full preview. (#176, PR #177, #204)
- Application access uses a row actions menu, unified find-or-invite, visible
  disabled confirmation, hides status without read capability, and rejects
  row-targeted invitations for accounts already linked to another row. (#178, PR #180)

### Earlier V3 integration notes

- Remove the unused bootstrap and standalone console-registry HTTP handlers.
  Their former paths follow normal SPA handling. The internal registry provider
  and supported metadata endpoints remain available. (#153)

- Standalone dev/test onboarding can use the development mailbox instead of
  `EMAIL_FROM`, with mutually exclusive mail inputs and a separate ops MCP server.
  Open registration establishes identities; `allowCreate: false` reserves org
  provisioning for ops. The installed-consumer proof reads sign-in/invitation
  links through the mailbox handler and provisions through the ops route before
  checking CRUD, roles and isolation. See [onboarding](docs/sdk/onboarding.md). (#43 s4)
- Add the separate `workbase ops` MCP server for operator-provisioned organizations
  and optional development mailbox reads using the s2 sidecar. Environment-only
  credentials, loopback-only HTTP, fixed errors and token redaction keep operator
  access separate from tenant data tools. See [operator onboarding](docs/sdk/dev-mailbox.md#operator-onboarding-with-mcp). (#43 s3)
- Add an opt-in development mailbox sidecar Worker for the exact `dev`/`test`
  stages, with a dedicated secret and bounded, read-only recipient lookup.
  Production provisioning rejects the option and application bundles exclude the
  mailbox entry. See [first-owner onboarding](docs/sdk/dev-mailbox.md). (#43 s2)
- V3 standalone authoring uses literal config/schema/access/UI/locales, then
  schema planning → access lock → OpenAPI → checks/typecheck → an Instance-owned
  Vite console and Worker. Init copies authored files without generating artifacts;
  candidate installs use three coordinated tarballs and identical overrides. See
  [consumption and local bootstrap](docs/sdk/consumption.md), based on
  `packages/mcp/templates/standalone/package.json` and `scripts/smoke-template.ts`.
- The installed-consumer smoke checks frozen tarball installation, deterministic
  artifacts, builds, migration order/idempotence and repeated init, then real local
  Worker/D1 sessions through outbox magic links and invites. It exercises cross-org
  denial, CRUD/restart persistence, omitted/null PATCH, stale-write 409, paging/search,
  unlink access loss, and four routes at two widths in cs/en. The extra language and
  nullable field come from an unpacked test fixture, not the shipped template
  (`scripts/fixtures/installed-consumer/`, `scripts/lib/installed-consumer-live.ts`).
- Smoke isolation applies to post-install commands in steps 1–7; bootstrap,
  installation, initial init and npm ci are outside it; the repeated init
  in step 7 is isolated. Live steps 8–9 use a JS loopback
  guard, not kernel isolation. The browser origin filter covers routed HTTP only,
  not WebSockets; native workerd/Chromium networking is outside the JS guard.
  A detached supervisor owns the live process group and a parent-pipe lifeline,
  sweeps descendants on completion or pipe closure with TERM then KILL, and must
  publish its final teardown marker with a successful live result. Timeout or
  incomplete teardown fails the smoke (`scripts/smoke-template.ts`,
  `scripts/lib/installed-consumer-network.cjs`,
  `scripts/lib/installed-consumer-supervisor.cjs`,
  `scripts/lib/installed-consumer-processes.cjs`,
  `scripts/lib/installed-consumer-live.ts`).
- **Supported metadata endpoints:** `/schema`, `/console-info` and console-model
  routes remain in `packages/core/src/app.ts`; the smoke asserts `/schema` returns
  200. Its browser checks absence of legacy requests, not unknown-path 404s
  (`scripts/smoke-template.ts`,
  `scripts/lib/installed-consumer-live.ts`).
- Deferred slices and the narrower local substitutes are recorded below. These
  probes are implemented in `scripts/lib/installed-consumer-live.ts` and
  `scripts/smoke-template.ts`; remote work remains in the
  [phase-2 checklist](docs/sdk/phase-2-checklist.md).

  | Slice | Deferred acceptance | Current substitute |
  | --- | --- | --- |
  | 5/6 | Config-writer removal | Template `.mcp.json` has data MCP only; no claim that config-writer code was removed. |
  | 15 | Retired endpoints/archives return 404 | Browser avoids legacy endpoints; consumer has no archive/versions directory. No retirement claim. |
  | 17 | Seeded roles and automated DB keep/reset | Real local sign-up/invite sessions; manual reset/replay in phase 2. |
  | 18 | Registry install and prerelease identity | Tarball sha512 integrity and coordinated-version assertions. |
  | 19 | PR preview deployment and close cleanup | Manual deploy/remove in phase 2. |

- Fresh `defineConfig` Instances apply SDK system/auth/account DDL in the reserved
  `workbase-sdk` namespace of `_plugin_migrations`, then plugins, then domain SQL.
  Verification follows the domain ledger; SDK/plugin failure blocks domain SQL
  and Worker upload. SDK-only migrations do not create domain revisions.
- New-era deployments reject old or mixed database history with
  `migration_unsupported_history`; an explicit reset is required. No deployed
  history is copied or mutated. Legacy inline `defineInstance` behavior remains.

## 0.2.15 — 2026-11-11

- Row invitations follow-up: invitations unaccepted for 7 days show as expired and cannot be accepted (resend issues a fresh token), console filter by access state, copy-link action for actors allowed to invite, member navigation limited to entities their policies allow, and documented complete token operation allowlists with constrained-token tests. (#176)

## 0.2.14 — 2026-11-11

- Invite accounts from entity rows: console row access state (no account / invited / signed in), invitation create/resend/cancel gated by the `create` operation plus the invite permission, account link written only on atomic acceptance (409 on duplicates, confirmation for existing members), and access removal that also cancels open invitations. (#176)
- Minor additive change: add optional `OPS_TOKEN` (`opsToken` in provisioning) for protected operations, with boolean diagnostics. It takes precedence over `INTERNAL_TOKEN`; legacy-only deployments keep their existing behavior and `X-Internal-Token` header.

## 0.2.13 — 2026-11-10

- Add policy-only `actorLinkedIn` for protected user links: organization-scoped live account/issuer authority collected across the full related-policy graph and asserted once outside Boolean and relation negation, execution-time token expiry, an indexed EXISTS without target read-policy recursion, and atomic write pre/post-image enforcement. MCP config validation and serialization preserve the predicate. (#172 G1)

## 0.2.12 — 2026-11-09

- MCP verifies registry SDK package identities and integrity through portable primitives and installs upgrade targets in isolation with a packaged verification bridge. (#218, #220)
- Public `upgrade_sdk` proposals support target-bound validation, migration preview and disposable verification with durable evidence; promotion writes the exact verified artifacts and SDK metadata transition while preserving the Instance revision and application bytes. (#222, #224)
- SDK-upgrade submission through `submit_change` and the automatic PR-to-Production flow remain unfinished; this release does not complete the end-to-end SDK upgrade workflow.

## 0.2.11 — 2026-11-08

- Prepare the first public SDK release from `jakubknejzlik/workbase-sdk`: GitHub Actions OIDC Trusted Publishing with npm provenance for core, plugins and mcp.

## 0.2.10 — 2026-11-07

- Existing Instances upgrade to Model B through a core plugin-ledger migration (`workbase-core/001_model_b`): role CHECK constraints are removed from memberships/invitations/access_tokens with a column- and index-preserving rebuild, roles are validated in code, account-entity `users` rows are backfilled from Better Auth, and the migration fails closed (`migration_blocked`) on ambiguous data or incoming foreign-key actions. (#177)
- `add_user_link` links an account to a record through a protected account link field with per-entity uniqueness; the caller's role is pinned between prepare and plan (a role change in between returns 403 with no writes). (#174)
- Test harness retries local D1 `SQLITE_BUSY` contention. (#151)

## 0.2.9 — 2026-11-07

- Membership roles are managed through MCP (`add_role`, `remove_role`, `set_permissions`, `set_organization_permissions`) and every role grant — invitation create/resend/accept, member role change, machine token issue — goes through one core subset check (`canGrantRole`): the actor must hold every entity operation and organization action of the target role, unknown roles fail closed, and live SQL guards recheck the issuer's membership inside the same D1 batch. The configured owner role and the built-in `member` role (no default grants) are always present and cannot be removed; `member` is not offered as an invitable/default role in the console until #177. (#175)

## 0.2.8 — 2026-11-06

- Allow adding an optional (nullable) reference to an existing entity: the planner rebuilds the affected table atomically in one D1 batch, keeps existing records and NULL links, recreates supplemental indexes and uses the fresh-schema shape for the organization-scoped composite FK and scoped ref index. Required references stay blocked with an explicit manual-backfill reason; tables whose physical shape drifted from the generated schema (generated columns, WITHOUT ROWID, partial/unnamed unique indexes, triggers, unclassifiable DDL) are refused instead of rebuilt. (#173)

## 0.2.7 — 2026-11-05

- Show an empty reference (NULL foreign key) as `—` instead of the "unavailable record" placeholder across lists, detail, joined columns, dashboard and pickers; deleted or forbidden targets still render as unavailable and stay indistinguishable. Absence and availability propagate separately through chained computed references.

## 0.2.6 — 2026-11-05

- Add MCP `set_label` and `set_locale` config operations, composable with display-expression changes in one proposal; generated display captions resolve the new labels.
- Document both operations in the bootstrapped instance `CLAUDE.md`.

## 0.2.5 — 2026-11-05

- Format date/datetime operands in composed display labels with the console's shared field formatter, locale and timezone across lists, reference cells and create/edit pickers. Preserve raw SQL values for search, sorting and cursors.
- Caption expression display columns with the localized singular entity label instead of the generated field name.

## 0.2.4 — 2026-11-04

- Add read-only computed fields (including scoped refs) and serialized ts-query expressions as record display labels. SQL filtering, sorting, paging and picker search evaluate scoped values; masked dependencies return NULL.
- Validate raw-free expression nodes, schema references, result types, dependency cycles and display path limits. Every subquery and ref uses current organization and row policies.
- Add MCP computed-field authoring operations and expression display changes with metadata-only migration previews and history.
- Respect the instance locale in the console, use entity labels in create actions, and keep mobile list Actions beside the primary column without clipped neighbours.
- See [computed field authoring and MCP operations](docs/computed-fields.md).

## 0.2.3 — 2026-11-04

Patch release of all three SDK packages; repairs the 0.2.2 upgrade path.

- Config MCP starts with legacy missing/invalid `displayField` declarations.
  `inspect_schema` includes validation diagnostics; `validate({instance})` returns
  every display-field error and its suggested MCP change without editing config.
- New `set_display_field` change updates an existing entity's title metadata.
  Batch all suggested repairs, validate and preview, verify on disposable D1, then
  promote. Data, tables and historical SQL are preserved; promotion records a new
  config version and metadata-only revision migration. Refs and unreadable fields
  remain invalid titles. Runtime validation remains strict.
- Planning accepts an older validated physical baseline and upgrades its SDK
  metadata in the normal revision migration. Invalid archived configurations stay
  visible in history with rollback blocked until repaired.
- Release gate and packed-template smoke repair the real sanitized 0.2.1 revision-3
  fixture through MCP, including data/history preservation and no destructive SQL.
  See [the upgrade instructions](docs/sdk/getting-started.md#upgrade-existing-configs-to-023).

## 0.2.2 — 2026-11-04

Patch release of all three SDK packages.

- **Breaking for schemas without a record title:** every entity that is listed in the
  console or targeted by a `ref`/relation must declare a readable `displayField`.
  Validation fails with a suggested field instead of the old build-time warning.
  The hidden per-project display hints map is gone; the project schema is the only source.
- Console: a column headed "ID" always shows the real (shortened) record id, never a label.
  The record-name column is headed by the `displayField` label. Fallback label is the
  shortened id instead of "Unnamed Record".
- MCP planning sets `displayField` when proposing entities; `verify:deploy` rejects
  served schemas with unresolved display fields.

## 0.2.1 — 2026-11-04

Patch release of all three SDK packages.

- Core: `provision()` now works in a consumer's real `sst diff`/`sst deploy`.
  Provision config is evaluated outside SST's ts-node loader (plugins no longer use
  directory imports), and Pulumi is loaded from SST's platform runtime instead of the
  consumer's copy, fixing `b.Va is not a function` during resource registration.
- CI: new packed-SDK `sst diff` smoke (`scripts/sdk-sst-smoke.ts`) in `check`.

## 0.2.0 — 2026-11-04

All three SDK packages (`@workbasehq/core`, `@workbasehq/plugins`,
`@workbasehq/mcp`) release together at `0.2.0`.

- Core: packaged migration/schema helpers at `@workbasehq/core/infra`, the
  `workbase-migrate` CLI, and explicit-input SST `provision()` at
  `@workbasehq/core/infra/provision`. Deployment tooling stays optional for runtime
  and migration-only consumers.
- Console: generic browser models load from the runtime console model contract,
  registry and live capabilities, including unfamiliar instance IDs and new entities.
  Prebuilt generic assets ship inside plugins; resolve them with
  `consoleAssetsDir()` from `@workbasehq/plugins/console/assets`.
- MCP: the empty standalone registry template uses packaged migrations, provisioning
  and console assets. `workbase init` reads MCP package metadata and pins all three
  SDK dependencies to `0.2.0`; no producer checkout or private console archive is needed.

**Breaking changes**

- The console model contract replaces the producer's compiled instance-model
  catalog. Private domain workflows and UI customizations are excluded from the
  generic console; consumers supply domain extensions separately.
- Fresh MCP projects start with empty entities, permissions and policies and use
  thin SST entrypoints with explicit deployment/auth/email inputs. Existing
  tarball/override templates need migration to the registry layout.
- Plugins requires core `0.2.0` exactly. Core runtime/schema metadata reports
  `0.2.0`; review schema compatibility and migration history when upgrading an
  existing instance. Never regenerate committed migrations.

## 0.1.0 — 2026-11-02

Initial public release of the Workbase SDK under the `@workbasehq` npm scope,
licensed under Apache-2.0, with exactly three packages:

- `@workbasehq/core` — configuration, authorization, migrations and runtime primitives.
- `@workbasehq/plugins` — ten plugins as subpath exports: `/audit`, `/console`,
  `/identity`, `/idp-auth`, `/local-auth`, `/machine-credentials`, `/mail-outbox`,
  `/members`, `/organizations`, `/permissions`. There is no root export.
- `@workbasehq/mcp` — configuration MCP, data MCP and the standalone template.
  `workbase-mcp [config]` and `workbase-mcp data` run separate server processes.

The console stays private and is distributed only as a built tarball.
The SDK follows a `0.x` API commitment: breaking changes are allowed and recorded
here from the first release. See [ADR 0007, point 7](docs/adr/0007-open-sdk-closed-product.md#decision).
