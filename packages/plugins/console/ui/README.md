# Console UI data and build adapters

`@workbasehq/plugins/console/ui` is a browser-safe data contract. Import entity
**types** directly from `schema/<entity>`; never import config or entity values
into UI sources. For example:

```ts
import type worker from '../../schema/worker'
import { entityDetailPage, layout } from '@workbasehq/plugins/console/ui'
export default entityDetailPage<typeof worker>('worker', {
  title: 'worker.detail', recordParam: 'workerId',
  layout: layout<typeof worker>(['name']),
})
```

The file `ui/workers/$workerId/index.ts` determines the path. Detail/edit helpers
require `recordParam`. Links use `link('worker', 'detail')`, normalized to a path
and explicit parameter bindings; `buildPath` rejects missing and extra params.
Slot prop specifications and parameter/binding declarations are data.

The `/check` entry validates sources before evaluation and normalizes a strictly
validated, deterministic manifest. Only function-valued page/slot `component`
properties are stripped. The manifest and generated route tree belong in an
ignored generated directory, never in source control.

Allowed `ui/**/*.ts` top-level code runs at the same trust as `vite.config.ts`.
This is not a sandbox. Unresolved or unclassified imports are rejected. Browser
components live in `-` directories; only custom pages and slot registries import
them. They are replaced with functions only in the extraction server.

- No `/me`, capabilities, hiding, action registry or access card (slice 12). `action` nodes are rejected.
- No `query()` grammar, MCP AST editing, `access.lock` consumption, legacy `frontend-console` changes or packaging proof (slice 18).

Use `consoleUI()` from `/vite` in the Instance's Vite plugins. It loads config
through `loadConfig`, checks the entire UI import graph, then evaluates only UI
sources with extraction-only component stubs. Install the optional peers `vite`,
`@tanstack/router-generator`, `es-module-lexer` and `typescript`; the generated
application also needs `@tanstack/react-router` and React.

Import `routeTree` from `./.workbase-ui/routeTree.gen`. The adapter generates
wrappers with the real `/react` `RouteView`, metadata and declared route bindings. Add `.workbase-ui*` to the Instance's `.gitignore`.
The directory is an atomic symlink to a completed generation; regeneration
failures retain the last good tree and send Vite's error overlay. Successful
regeneration invalidates modules and sends a full reload. The plugin exposes
`idle()`, `generation` (manifest, hash and paths), and `error` for tooling/tests.
An unused new schema file triggers regeneration without changing the manifest
hash; it is never imported or evaluated by extraction.

Manifest v3 includes field type/editability metadata for entities referenced by
pages. `/client` exports the framework-free `createClient` and pure `diff` body
builder. Create one client per injected `{actorId, orgId}`; replace it on scope
change. Pass an `AbortSignal` to each request. `client.list(entity, metadata)`
creates a list session: `load({search, sort, dir, page, limit}, signal)` resets
it and `more(signal)` follows its forward-only cursor. The root limit defaults to
25; `page` above 1 is read by offset. When the server cannot count the matching
records, the page is ignored and the session starts at the first page.
Entity `/api/` validation errors include only issue paths and codes; existing
profile error envelopes remain unchanged. Writes use same-origin cookies, JSON, per-draft idempotency keys and quoted
versions; browsers supply Origin/Sec-Fetch-Site. Never inject Bearer credentials.

Known gap: the server validator still accepts whitespace-only names. The generic
form builder trims strings and blocks empty required values; this slice does not
change global validation. Browser/Worker restart means persisted D1 data;
drafts are intentionally not persisted.

The `/react` entry exports `ConsoleProvider`, `RouteView`, `PageView`, `useRecord`,
`useList`, and the recursive `renderNode`. The host injects identity and `t`:

```tsx
<Session orgId={orgId} t={t} baseURL="">
  <RouterProvider router={router} />
</Session>
```

Use the generated route tree with TanStack Router. `PageView` also accepts an
injected navigation callback for hosts without generated routes. Slot registries
remain real browser components; wrappers import `ui/-slots.ts` and pass only
slot-declared field values. Titles go through `t` and the shared dictionary validator. Optional peers are React, TanStack React Router and React Query. Data always
comes from HTTP, backed by the Worker/D1 API; the runtime ships no memory store.

Forms send only changed, placed, editable fields. Save uses the declared detail
binding (or list when detail is absent). Cancel returns to detail from edit and
list from create; dirty cancellation and router back ask for confirmation.
Version conflicts retain the draft until **Reload server copy** is explicitly
chosen. That action replaces the draft; subsequent saves diff against the fresh
version. Unknown field types show an explicit unsupported error.

A `ref` field (except `userLink`, which stays with the access card) shows the
`displayField` of the referenced record, never its ID. A record or label the user
may not read shows **Unavailable**. The list asks for labels in its own list
query, so rows add no requests. The server limits what one query may join; when
it answers `query_too_expensive`, the client halves the label batch and loads the
rest in further queries for the whole page, never one per row. A label that does
not fit even alone is read from the referenced entity itself; there an optional
reference to a record the user may not read stays blank (#473). When the user may
not read that entity or its display field at all, the references show
**Unavailable** and the list and record still load. Detail and edit load the labels of
their one record the same way. In detail the label links to the referenced entity's
single detail page when the user may open it; otherwise it is plain text.

### List pages

A list page needs no authoring change unless it declares
[filters and views](#filters-and-views). It follows the
[List v2 pattern](../../../../docs/ui/patterns/list-v2.md) of the prebuilt console,
with its sizes and tokens written into `styles.css`: the shared components of
`packages/ui` are private and built with Tailwind and global element rules, while
this package ships as source.

- The page heading and the create button share a row. The card below holds the
  search box, the rows and the footer.
- From 768 px the rows are one table. The `displayField` comes first, then the
  fields of the layout in order. A field appears once; sections, columns and tabs
  of a list layout give up their structure, and slots get a column without a
  header. Numbers are right-aligned; dates, yes/no and references are centered. A
  table wider than its card scrolls inside it and says so. Clicking a row opens
  the record, as its title does.
- Below 768 px each record is a stacked row with captions, and two selects choose
  the sort column and its direction.
- Only columns of the list sort. A column header goes ascending, descending, then
  back to the default (the `displayField`, ascending), and announces its
  direction through `aria-sort`. A reference column sorts by the label it shows.
  Account links and columns of other types do not sort. When the `displayField`
  is itself a reference, the default order is by its stored value and no header
  claims a direction.
- The footer shows the exact range and total, the page size (10, 20, 25, 30, 50
  or 100; default 25) and numbered pages. Each page is one list query. When the
  server cannot count the records, it shows "At least N" and **Load more**.

The URL keeps `search` (committed 500 ms after typing stops), `sort`, `dir`,
`page` and `size`, so a reload, a copied link and **Back** from a record show the
same list. A value that is not valid reads as its default. A setting the page
binds with `bind` uses the bound parameter's name; a declared search parameter
with one of these names for another purpose keeps it, and the list uses
`list_<name>`. A host that embeds `PageView` without `RouteView` keeps these
settings in memory unless it passes the `location` prop.

### Filters and views

`entityListPage` takes two optional settings. A list without them looks, asks and
works as before.

```ts
entityListPage<typeof task>('task', {
  title: 'tasks.list', layout: ['status', 'owner', 'project', 'due'],
  filters: ['status', 'owner', 'done', 'due', 'estimate'],
  views: [
    { id: 'mine', title: 'tasks.views.mine', default: true,
      where: { owner: { me: true }, done: { eq: false } }, sort: { key: 'due', direction: 'asc' } },
    { id: 'closing', title: 'tasks.views.closing', where: { due: { period: 'this_month' } } },
  ],
})
```

`filters` names fields of the listed entity, in the order of the panel. Neither a
filter nor a view sort needs a column.

| Field type | Control | Query |
| --- | --- | --- |
| `enum` | one checkbox for each value | `in` |
| `ref` | the reference picker, one record | `eq` |
| `bool` | Any, Yes or No | `eq` |
| `datetime` | from and to dates, both included | `gte`, `lt` |
| `int`, `float` | minimum and maximum | `gte`, `lte` |

Other types and account links cannot filter. A referenced entity needs a
`displayField`. Dates are whole days of the browser's time zone.

A view has an `id`, a `title` (a `ui:` key), and optionally `where`, `sort`
(`{ key, direction }`) and `default`. `where` uses the operators of the generic
console's list views: `eq` and `isNull` for every type, `in` also for `enum` and
`ref`, and `gte`, `gt`, `lte` and `lt` for dates and numbers. A `datetime`
operand is an ISO instant in UTC. Two conditions stand alone on their field:

- `me: true` on a `ref` field: the records of the referenced entity whose account
  link is the signed-in user, or that user when the field refers to `users`;
- `period`: `today`, `this_week` (from Monday), `this_month` or `this_year` on a
  `datetime` field, in the browser's time zone.

At most one view is the default; without one the list starts at **All**. The list
adds **All** first, unless a view has the id `all`, which has no `where`. The view
conditions, the chosen filters and the search narrow each other. Choosing a view
keeps the filters and the search and starts at the view's sort.

The panel is a draft until **Apply**; **Cancel** and Escape drop it. Each applied
filter is a chip that can be removed, and **Clear filters** removes all of them,
also from the empty state. View conditions are part of the view and have no chip.

The server authorizes every query as before. A filter on a field the user may not
read, or on a reference the user may not search, is absent. A view is absent when
it filters by a field the user may not read. Only a `me` view also checks the
referenced entity: it needs `read` on `users`, which a policy can limit to the own
row (`{ id: { eq: '$actor.id' } }`), and on the account link of the referenced
entity. Filters and views change no query limit.

The URL keeps `view` and `filters` next to the other list settings, so reload, a
copied link and **Back** restore them. Unknown or invalid values are ignored.
`check:ui` rejects an unknown or unsupported filter field, an invalid view
condition or sort field, repeated view ids, two default views, a missing view
title and these settings outside an entity list page.

`test/browser/list-filters.test.ts` covers this against the local Worker and D1
in Chromium, in English and Czech; `WORKBASE_UI_SCREENSHOTS` captures the list
with open and active filters, views and the empty state at 390, 900 and 1440 px.

### Related records on a detail page

A `ref` field shows the record a page points to. `related` lists the records that
point back to it:

```ts
import type company from '../../schema/company'
import type contact from '../../schema/contact'
import { entityDetailPage, layout, related } from '@workbasehq/plugins/console/ui'
export default entityDetailPage<typeof company>('company', {
  title: 'companies.detail', recordParam: 'companyId',
  layout: layout<typeof company>(['name',
    related<typeof contact>('contact', 'company', ['position', 'email'], 'companies.contacts')]),
})
```

The arguments are the other entity, its `ref` field that points to the current
entity, the fields to show, and the `ui:` key of the card heading. The node is
allowed only on an entity detail page. `check:ui` rejects an unknown entity, a
field that is not a `ref` to the current entity, an unknown, repeated or
account-link column and a missing heading translation.

Each row shows the `displayField` of the record, which links to its single detail
page when the user may open it, and then the chosen fields as a list shows them:
the same table or stacked rows, without sorting.
One card asks one query for each page of 25 rows, ordered by the display field;
**Load more** asks for the next page. Reference columns get their labels as list
rows do. A card has no sorting, search or filters, and many-to-many relations are not
supported.

The card is absent when the user may not read the entity or the `ref` field. The
server authorizes the query either way. The create button appears only when the
user may create such a record and write the `ref` field, the entity has one create
page without parameters, and that page's layout places the field. The form opens
with the reference filled in and the user can change it. The value travels in
router history state, not in the URL. A host that passes its own `navigate` to
`PageView` gets it as the second argument and hands it back as the `prefill` prop.

Create and edit use a picker with the interaction of the generated console's
relation picker: focus or click opens it, typing searches `displayField` on the
server, Arrow keys and Enter select, Escape or leaving closes, and **Load more**
or scrolling pages the results. It lists only records the server returns to this
user. Optional values have a clear button. Saving leaves an unreadable reference
unchanged unless another record is picked. Without permission to read the target
there is no picker.

Local acceptance: `bunx vitest run --config
packages/plugins/console/ui/vitest.config.ts` covers renderer states and browser
history in jsdom; `bunx vitest run packages/core/test/console-client.test.ts`
executes the same client against the real Worker and native D1 with a synthetic
optional field, including persisted values read by a fresh Worker/client.
`test/browser/relation.test.ts` covers reference fields against the local Worker
and D1 in Chromium; set `WORKBASE_UI_SCREENSHOTS` to an existing directory to
capture the list, form, highlighted option, detail, unavailable edit form and
Czech empty search at 390 and 1440 px for visual review. The same file covers the
list table, header sorting, URL state and paging, and also captures the table at
900 and 1440 px.

Manifest v3 carries `omit`, `col(node, span)` and finite `defineKeys` families from
`ui/keys.ts`. Columns are direct row children. Responsive spans inherit through
xs/sm/md/lg/xl with xs defaulting to 12. A row must total at most 12 at each
breakpoint; all-12 rows stack. Mixed rows do not reset their sum at full-width cells.
Detail pages place or omit every field; forms cover editable fields. Slot field
props count as placement; protected account links require slots or omission.

`validateInstance(root)` from `/check` collects sorted findings. Run the same
validator with `bun run check:ui [root]` (the root script defaults to the committed
four-page cs/en fixture). Domain keys are `entity.<entity>` (plural),
`field.<entity>.<field>` and `enum.<entity>.<field>.<value>`. The SDK-injected users
projection is SDK-owned, outside authored domain inventory. UI titles, key props,
TSX translation calls and finite dynamic families construct the UI inventory.
Dictionary keys cannot create requirements themselves. Every configured locale
must provide the required keys, plural forms and matching interpolation variables.

Non-goals:
- No action nodes or reason keys (slice 10).
- No `/me`, profile storage, capability hiding or access card (slice 12).
- No MCP translation operations, `CustomTypeOptions` typing, ICU, nested keys or contexts.
- No languages beyond cs/en, no date/number formatting helpers, no visual/axe checks.
- No list-column completeness and no `frontend-console` changes.

The V3 standalone template wires this validator through its `check:ui` script.

`/i18n` uses the optional `i18next` ([configuration](https://www.i18next.com/overview/configuration-options)) and React peers.
Import bundled resources from `.workbase-ui/locales.json`, then call
`initI18n({ languages, profile, catalogs })` once during host startup. It returns
`{ t, languages, language, changeLanguage, subscribe }`; authored TSX imports
`{ t }` directly from `@workbasehq/plugins/console/ui/i18n`. `createI18n` creates
an independent runtime for tests or isolated hosts. Pass the returned runtime's
`t` and the runtime as `i18n` to
`ConsoleProvider` for live copy updates, and render `LanguageSwitcher` from
`/react` with `{ i18n }`. It appears only for multiple configured languages.
`resolveLanguage(profile, languages)` uses a configured profile language or the
first configured language. Neither detection nor browser/profile storage occurs.

The named `t` is for React rendering and reads the consuming `ConsoleProvider`'s
translator; it has no global translator fallback. Use the returned runtime's
`i18n.t` for event handlers and non-React callers. Async SSR work outside the React
render tree must carry its own runtime; request isolation there is out of scope.

Namespaces are `domain`, `ui` (the default), and `sdk`, with flat dotted keys.
`fallbackLng: false` prevents language fallback; missing keys render `⟦ns:key⟧`
and log an error. Interpolation values are escaped by React. Entity labels take
`{ count }`; plural forms must match each language's `Intl.PluralRules` categories.
Optional `domain:entity.<entity>.singular` names entity forms accessibly, and
`domain:entity.<entity>.object` supplies the object in `sdk:createEntity`
(“Create {{object}}” / “Vytvořit {{object}}”). Without an object form the renderer
uses `sdk:create`. These named forms appear in the inventory as optional;
once authored in one enabled language, each enabled language must supply them.
Page and navigation titles remain independent `ui:` keys.
MCP V3 `set_label` writes these keys and counted forms in the existing presentation
batch. Entity captions require explicit `pluralForms` (`one/other` for English;
`one/few/many/other` for Czech); field captions use `field` and `label` instead.
SDK cs/en catalogs ship in `src/locales`; optional partial
`locales/<lang>/sdk.json` overrides merge into the generated resources. Unknown
SDK keys, extra interpolation variables and `$t(` nesting fail validation.

The AST text lint scans only admitted `.tsx` files. It rejects letter-containing
JSX text, string/template children (including `&&`, `||`, `?:`) and literal
`title`, `alt`, `placeholder`, `label`, `aria-label`, `aria-description`,
`aria-placeholder`, `aria-roledescription`, and `aria-valuetext` attributes.
Translation calls must resolve to the SDK's named `t` import; aliases work,
shadowed imports fail. There are no disable comments.

Not covered: text via variables or helpers, other prop names, `.ts` files,
`confirm`/`alert`/`document.title`, CSS content, third-party components, record content.
This guards accidental bare text in authored files; it is not a sandbox.

The `Session` shell boots `/me` and live capabilities in parallel. Only a ready
session mounts its children, including `Shell` and the router. Failed boot offers
retry; unauthenticated and removed membership states show a generic message.
`Shell` takes the built manifest, hides unauthorized nav targets, and supplies an
accessible mobile disclosure. Parameterized nav targets require its `params`.

The pure `gate(caps, manifest)` is shared by routes, navigation and fields.
Missing grants deny. `ConsoleProvider` is available for custom hosts, which must
supply `caps` and handle `onAuthorizationFailure`; omitting caps grants no data
access in the renderer. Session drops to loading on a data read 403. After a refused
record create or update it reloads capabilities behind the mounted page instead, and
the form keeps its draft while it may still be opened. Session also refetches on tab
visibility, and replaces the client, query cache and drafts whenever canonical
`[actorId, orgId, caps]` changes. No capability data persists outside that scope.
Slots receive only declared authorized props and `t`. Action nodes consume only
the owning detail's `actions` entries, and use `ui:actions.<name>` labels.

The D3 A detail contract uses exact entity-scoped action names: `(entity, name)`
selects the declaration's full registered `command` identity (for example,
`record` / `close` maps to `record/close`). The wire key is `close`; names can
repeat on other entities. Keep the owning entity and record ID for dispatch and
refresh. SDK detail GET includes this top-level map with
`Cache-Control: private, no-store`; list/query responses omit availability.
`baseline: 'workbase-sdk'` reserves `actions` as both a field and relation name
to prevent metadata collisions. Legacy configurations intentionally allow those
names and retain their existing detail payloads without injected availability.
See the [SDK record-action contract](../../../core/src/schema/README.md).
Disabled generic actions retain native disabled-button semantics and describe
their translated reason through `aria-describedby`, as the access card does.
Authored reasons use `ui:`; core's `sdk.action_unavailable` fallback and `access.*`
reasons use the bundled `sdk:` catalog, including English and Czech fallbacks.

Register the SDK access card in `ui/-slots.ts` with an explicit dependency on the
account-link field. The extractor stubs this exact SDK component import; it does
not admit other React exports into data modules.

```ts
import { defineSlots, p } from '@workbasehq/plugins/console/ui'
import { AccessCard } from '@workbasehq/plugins/console/ui/react'
export default defineSlots({
  accessCard: {
    contexts: ['record'],
    props: { account: p.field('userLink'), access: p.access() },
    component: AccessCard,
  },
})
```

Place `slot('accessCard', { account: 'user' })` in the detail layout (`user` is the
Instance's account-link field). `p.access()` is implicit; authored values and form
or row placement fail validation. The renderer passes projected state/actions,
a bound `run()` using `actWith()`, and a lazy `candidates()` only with the
`members.read` grant. The card receives no entity, ID, client or identity. A masked
field omits the whole slot, and absent access state renders nothing.

Invitation links appear only from the mutation result, in component state until
unmount. They never enter either detail cache or GET state. Unlinking removes the
record/account link and leaves organization membership intact. SDK reasons use
`access.*`; other action reasons use the Instance's `ui:` namespace.

The full pack gate runs `test/browser/acceptance.test.ts` against local Worker/D1
and Chromium, including cookie sessions and the 390px interaction matrix. The
SDK CI and release workflows install the lockfile-pinned Chromium version first.


Mount `AuthShell` from `@workbasehq/plugins/console/ui/react` outside the
Instance `RouterProvider`. Create its runtime once with
`createAuthI18n({ languages, catalogs })`; this feeds `workbase:language` from
localStorage through the existing profile-language seam. Pass `{ manifest, i18n,
displayName: config.displayName, navigate: path => router.navigate({ to: path }) }` and the router as children.
The shell intercepts `/sign-in`, `/auth/complete`, and `/invitation` before
mounting the Instance router. Those first route segments are reserved.

Sign-in requests always use `/auth/complete`. The validated return destination
is consumed once from `sessionStorage['workbase.returnTo']`; only built manifest
routes and `/invitation?id=…` are accepted. Tokens are scrubbed with
`history.replaceState` immediately and retained only in the mounted invitation
component. Refreshing a token page discards the token; use the original link or
sign in and open the invitations inbox. All invitation requests use JSON POST
bodies and no referrer. `consoleUI()` injects the no-referrer HTML meta tag;
existing Worker responses also set the header on the SPA and invitation redirect.
The initial incoming link necessarily transports its token in the document URL;
no subsequent request URL, history entry, storage or console output retains it.

Slice-11 copy links carry **no mailbox proof**. On staging without an EMAIL
binding, the recipient sees “Invitation to <instance>” (the public `displayName`,
with Workbase as fallback), invited-email guidance, and “Sign in to accept”. That
button opens the inline magic-link form without resolving or accepting the invitation.
Copied links reveal no invitation metadata or state before recipient sign-in.
Server-verified delivered links retain their metadata preview and Continue flow.
An operator reads that second link directly from D1, using the query shape in
`scripts/identity-session.mjs`:

```sql
SELECT body FROM email_outbox
WHERE recipient=? AND subject='Workbase sign-in'
ORDER BY rowid DESC LIMIT 1;
```

Bind the recipient email. Open the returned link in that recipient's browser
within **10 minutes**. There is no outbox HTTP endpoint. The callback consumes a
safe destination, or uses the recipient inbox when there are no memberships.
Account mismatch screens reveal no invited email and offer a sign-out button.
The server remains the authority for resolving and accepting an invitation.

`localStorage['workbase:org']` stores the selected org only. One membership is
selected automatically, several offer a chooser, and none show the invitation
inbox. `Session` still validates membership and boots exactly `/me` and
capabilities in parallel; its optional `onState(kind)` reports existing states.
An unauthenticated state returns to sign-in; removal clears the org and offers
selection again. Identity and capability caches remain owned by `Session`.

The profile gate renders in place after a ready session, keyed by actor, or
before invitation acceptance. Only `completeness.complete` releases it. Names
owned by an IdP produce terminal copy with sign-out. A profile GET failure leaves
the normal app shell usable; invitation acceptance remains gated with retry.
PATCH failures retain the form, and each submit sends at most one PATCH.
Sign-out POSTs JSON, accepts 204/401, clears the org, and replaces the location
with `/sign-in`. Language persists across accounts on the same browser by design;
no identity or profile data is stored alongside either preference.

`consoleUI()` production builds stamp the browser identity in an HTML meta tag
and emit `build-meta.json` in the Vite output with `{ sha, builtAt }`.
The 40-character lowercase SHA is a digest of the emitted bundle before its own
identity is stamped into HTML. Hashed JS/CSS bytes are never rewritten after
filenames are assigned. It includes real browser components, bundled dictionaries,
CSS, HTML and copied `public/` assets in deterministic path order. The digest
normalizes the HTML's own SHA stamp and excludes `build-meta.json` (identity and
build time), git and environment SHA overrides. Rebuilding
identical assets retains the SHA; independent page/dictionary edits change it
without changing the schema revision. Development uses `unbuilt`.

The standalone template's `build:console` validates UI then runs Vite into
`dist/console`. Both Wrangler's custom build and SST's `run()` rebuild it before
serving/provisioning that directory. This follows ADR 0008 and supersedes #45's
shared prebuilt scaffold delivery. The host imports `AuthShell`, `Shell` and
`createAuthI18n` from `/react`, the generated routes/catalogs from `.workbase-ui`,
and the public `@workbasehq/plugins/console/ui/styles.css` external stylesheet.
On `/invitation`, the host must evaluate a static import of
`@workbasehq/plugins/console/ui/react` before rendering any console-styled content,
even when the stylesheet is imported first (see the host boundary below).
No producer UI workspace is imported. Keep explicit server `BUILD_SHA`/`BUILD_AT`
bindings consistent with this emitted metadata; the Worker reads it from the deployed assets.
Provisioning requires valid `build-meta.json` and checks its SHA against both the
HTML stamp and all emitted files before registering resources or uploading.
Missing metadata or changed assets fail closed; run `bun run build:console` again.

`AuthShell` fetches `/build.json` separately at boot and on visibility. On a valid
SHA mismatch it records `sessionStorage['workbase.reload.' + serverSHA]` **before**
reloading. The latch survives remounts and stays set for that tab's session, so a
persistent mismatch reloads once. `unbuilt` and other non-hex values cannot
trigger reload. Metadata failures leave the app usable. Disabled storage skips
a reload because a persistent latch cannot be guaranteed.

SDK record forms, sign-in and profile-gate forms register dirty state with their
owning shell. Reload waits until all registrations are clean or unmounted.
Custom forms can call the additive `useAuthDirty(dirty)` export from `/react`.
No draft values enter the reload watcher or browser storage. The latch is public
build state, independent of accounts and orgs.

On `pagehide` (including sign-out) the shell synchronously unmounts every private
view so the back/forward cache never stores account data. Unmounting a dirty form
during that teardown does **not** release a deferred reload: the departing
document is not reloaded, so the user's navigation completes and the destination
document loads the new build. A `persisted` `pageshow` re-boots the shell and then
releases a still-pending reload for the restored document. Compatibility note:
because the restored document re-boots from fresh `/me` and capabilities, unsaved
in-memory form drafts do not survive leaving the document and returning with
Back/Forward (as with reload or tab close). Navigation and session caches
retain their existing scope and recovery behavior.

The `console/ui/react` and `console/ui/vite` source subpaths are included by the
plugins package file list and producer staging, including the UI README. The
staged-tarball regression verifies the actual React/Vite exports. The standard `bash scripts/sdk-pack.sh` gate also
requires the private vocabulary input; a missing secret prevents a release
archive from being certified. The built HTML probe rejects inline script/style
and verifies the no-referrer meta tag. Browser acceptance records every flow and
fails if it requests console-model, console-info, `/schema` or retired metadata routes.

Personal saved views in the generated console are browser-local, scoped by verified
instance, user, organization and entity, and never restored automatically. They
store filters, sort/direction, configured preset ID and row-access selection only.
English/Czech controls explain: “Saved in this browser only. Removed when you sign out.”

The shared browser storage protocol is exported from
`@workbasehq/plugins/console/ui/saved-views` (`savedViewsKey`, `loadSavedViews`,
`changeSavedViews`, `clearSavedViews`, and limits/types). Hosts must supply a scope
only after successful `/me` verification and organization authorization; never
obtain identity from storage. Hosts must call `clearSavedViews({ instance, userId })`
on explicit sign-out, before navigation, to remove that account’s saved views
across all organizations/entities. If the verified account/instance is unavailable,
call `clearSavedViews()` to remove only this feature’s keys. Storage failures do
not block logout. Ordinary 401/expiry redirects must not invoke cleanup. The
existing `AuthShell` uses the unknown-scope fallback on explicit sign-out.

The generated list adapter lives beside `list-model.ts` and uses
`searchFromState`, `validateListSearch` and `stateFromSearch` with current
capabilities. Its host passes `savedViewsScope` to `GeneratedReadPage`; absent scope
hides the feature, and embedded lists never display it. Apply navigates with
canonical search, resets cursor history and retains `listStateDropped`.
The V3 `ListView` in this package has a separate binding/client model and does not
reuse that generated list. Its saved-view controls and an adapter to the shared
validated `ListSearch` pipeline remain an open integration point; this change
exports the storage protocol and wires cleanup, without changing V3 list routing.


## Stored values and form inputs

List, detail and read-only form values follow the active SDK language; a host
that passes no `i18n` to `ConsoleProvider` gets the browser's default locale.
An empty value stays empty. Stored values and API contracts do not change.

| Type | Read as | Edited as |
| --- | --- | --- |
| `datetime` | medium date and short time, browser time zone | `datetime-local` input |
| `int`, `float` | grouped, language decimal separator, no rounding | number input |
| `bool` | `sdk:true` / `sdk:false` (Yes/No, Ano/Ne) | checkbox |
| `text`, not the display field | line breaks kept in detail and forms | multi-line input |

A `datetime` is entered in the browser's time zone and sent as an ISO instant in
UTC. A stored value without a zone is read as UTC. The input shows seconds and
milliseconds only when the saved value has them, and a value nobody edited is not
sent, so its precision and text stay as they are. A partly typed date blocks the
save; emptying every segment by keyboard clears the value. An optional `datetime` or `bool` has a “Clear value” button that sends
`null`; an unset optional `bool` shows as indeterminate. An unchecked required
`bool` on a new record is sent as `false`. Untouched `string` and `text` values
are not trimmed or resent.

## Default visual foundation

The public React entry loads the shared V3 stylesheet automatically. A newly
scaffolded standalone console needs no host CSS import or theme configuration.
Existing imports of `@workbasehq/plugins/console/ui/styles.css` remain compatible.
The non-React contract, checker and CLI do not load CSS.

On `/invitation`, dynamically importing `AuthShell` after rendering console-styled
markup (including SSR markup) is unsupported because font requests could carry
the invitation URL as their Referer before the React entry evaluates.

Shared light/dark roles are exported as
`@workbasehq/plugins/console/ui/tokens.css`. Alata Regular and its OFL licence
are bundled at `console/assets/assets/Alata-Regular.ttf` and
`console/assets/licenses/alata/OFL.txt` in the plugins package; the browser makes no remote font request. See the package
NOTICE for provenance. Optional host overrides can set inherited `--wb-*`
properties; the SDK uses low-specificity owned hooks and does not reset host or
slot elements. Use the host's existing dark class to select dark roles.

`AuthShell` sets a document marker while mounted, activating a zero-specificity
CSS default of `margin: 0` on the body. The last shell to unmount removes the
marker and deactivates that default. Host CSS and inline margins take precedence;
`AuthShell` never saves or writes inline margins. Embedded components do not
activate this lifecycle.
`AuthShell` synchronizes the document `lang` with the active SDK language,
including persisted preferences and language changes. The template HTML's
initial language is only a fallback before the runtime mounts.
