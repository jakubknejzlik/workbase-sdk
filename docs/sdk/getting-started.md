# Standalone V3 Instance getting started

The standalone template builds its own Vite console and serves it with a Worker from
three coordinated SDK packages: core, plugins and mcp. Use Bun 1.4.3 and Node
25.8.0. The canonical template and its operator guide live in
[packages/mcp/templates/standalone](../../packages/mcp/templates/standalone/).

## Init and install

Use the installed `workbase` CLI (`workbase-mcp` is an alias):

```sh
workbase init --root <dir> --id <id> --target cloudflare-github
```

Before a coordinated SDK version is published, install its three candidate
archives in a separate tools directory to obtain that CLI. Use the dependency
and override form below there too, with paths relative to the tools manifest.
Run `npm install` and put that directory's `node_modules/.bin` on your PATH.
Init only copies files and reports JSON with `created`, `unchanged` or `conflict`;
it performs no installation, generation or deployment and preserves existing bytes.

Init pins all three SDK dependencies to its own exact version. For an unpublished
candidate, copy the three matching archives into the Instance's `vendor/sdk/` and
replace only the SDK dependency entries. Add identical overrides at the manifest
root. Replace `<version>` with the coordinated version in the archive names:

```json
{
  "dependencies": {
    "@workbasehq/core": "file:vendor/sdk/workbasehq-core-<version>.tgz",
    "@workbasehq/plugins": "file:vendor/sdk/workbasehq-plugins-<version>.tgz",
    "@workbasehq/mcp": "file:vendor/sdk/workbasehq-mcp-<version>.tgz"
  },
  "overrides": {
    "@workbasehq/core": "file:vendor/sdk/workbasehq-core-<version>.tgz",
    "@workbasehq/plugins": "file:vendor/sdk/workbasehq-plugins-<version>.tgz",
    "@workbasehq/mcp": "file:vendor/sdk/workbasehq-mcp-<version>.tgz"
  }
}
```

Keep the generated React, TanStack, i18next, Vite, router-generator, lexer and
other third-party dependencies. Use file archives rather than workspace links,
directory links or TypeScript path aliases. In the generated Instance directory,
run `npm install`, commit `package-lock.json`, then use `npm ci` for frozen installs.
Registry installation of this candidate is deferred until its publication.

## Local start

After [installation](#init-and-install), run these from the Instance directory:

```sh
bun run migrate:plan --init
bun run openapi:write
bun run access:lock --write
bun run build:console
bun run local:setup
bun run dev
```

Then, with `bun run dev` still running and a second terminal:

1. Open `http://127.0.0.1:9290/sign-in` in a Chromium-based browser, enter
   `owner@example.test` and choose **Sign in**. No mail leaves your machine.
2. Run `bun run local:mail owner@example.test` and open the `body` URL of the
   newest message in the same browser. The link works once, for 10 minutes.
3. Run `bun run local:owner owner@example.test`.
4. Reload `http://127.0.0.1:9290/workers`, enter your first and last name, and
   the list shows the three sample workers.

`local:setup` applies the SDK, plugin and Instance migrations to the local D1
database and loads `seed.ts`. On the first run it also writes `.dev.vars` with
the loopback origin and a random secret; it never changes an existing file.
Running it again applies only pending migrations and adds no duplicate records.
`local:owner` makes the first signed-in person the `admin` of the sample
organization; invite further people from the console. The seed creates no
accounts or memberships, and nothing signs you in automatically.

`seed.ts` is the Instance's seed hook: synthetic records with stable IDs. The
three `local:*` commands work only on the local database. They refuse a deployed
`STAGE`, a deployed schema binding and any `AUTH_BASE_URL` that is not loopback
HTTP. To start over, stop the Worker and delete `.wrangler/state`.

### Invite a second person

Continue as the owner, with `bun run dev` still running:

1. Open a sample worker from the list. Under **Application access**, enter
   `staff@example.test` and choose **Invite**.
2. Run `bun run local:mail staff@example.test` and copy the `accept_url` of the
   newest message. It is the link the invitation e-mail would carry, and only a
   pending invitation has one.
3. Open it in a separate Chromium-based browser profile, so the owner stays
   signed in, and choose **Continue**. Enter a first and last name, choose
   **Save**, then **Accept invitation**; the second person now has the `staff`
   role.

## Author and generate

The scaffold has one `worker` entity, admin/staff access, English dictionaries,
and list, new, detail and edit pages. Author literal configuration in `config.ts`,
entities in `schema/*`, access rules in `access.ts`, pages/navigation in `ui/*`
and translations in `locales/en/*.json`. `runtime.ts` composes plugins and enables
interactive login outside the literal loader boundary. `config.ts` binds the generated
`openapi.json` for anonymous serving; the literal loader can generate it before it exists.

Run these commands in order for a fresh Instance:

```sh
bun run migrate:plan --init
bun run openapi:write
bun run access:lock --write
bun run check
bun run typecheck
```

The schema planner writes `schema.lock.json` and `migrations/0001_r1.sql` first.
OpenAPI generation follows and stamps revision and configHash. Access auditing
executes `runtime.ts`, so it needs both generated artifacts; `access:lock` already
includes `--write` and accepts the explicit flag too. Commit those files with `access.lock.json`,
`access.lock.md`, `openapi.json` and the install lockfile. Init ships none of these
artifacts and never overwrites them.

`check` runs `check:schema`, `check:access`, `check:openapi` and `check:ui` in that
order. UI validation includes dictionary completeness and bare-text checks.
`typecheck` runs `generate:ui` before TypeScript. `bun run build:console`
validates UI and builds the thin Vite host from Instance `ui/*`, browser components
and dictionaries, using public SDK renderer/auth/CSS exports. Wrangler and SST
both rebuild and serve `dist/console`; Vite is a consumer development dependency.
This follows ADR 0008 and replaces the shared prebuilt scaffold delivery from #45.
The bundle SHA includes browser components and dictionaries independently of the
schema revision or git SHA. The browser and `/build.json` share that identity;
the shared auth/CRUD watcher defers reloads while forms are dirty. V3 boot uses
compiled metadata with no console-model, console-info, bootstrap or schema fetch.
The shipped `.gitignore` ignores `.workbase-ui*`, `dist/` and `.sst/`.

For later physical schema changes use `bun run migrate:plan --base <git-ref>`.
`bun run check:schema` works without git; `bun run check:schema --base <git-ref>`
also checks migration linkage. Regenerate derived artifacts after authored changes
and review their diffs rather than hand-editing generated files.

## Related records on a detail page

To list, on a record's detail page, the records of another entity that refer to it,
add `related` to the page layout in `ui/`:

```ts
related('contact', 'company', ['position', 'email'], 'companies.contacts')
```

This lists contacts whose `company` field points to the shown company, with their
position and email. Add the heading key `companies.contacts` to every
`locales/<lang>/ui.json` and run `bun run check:ui`. The card loads 25 rows at a
time, respects read permissions and offers a create form with the reference filled
in. See [the console UI contract](../../packages/plugins/console/ui/README.md#related-records-on-a-detail-page).

Repeated init leaves matching files unchanged. Rewriting SDK dependencies or
editing `schema/worker.ts` produces conflicts for those files with bytes intact.
It also preserves generated artifacts and the lockfile.

## List filters and views

A list page can declare which fields filter it and which prepared views it offers:

```ts
import type task from '../../schema/task'
import { entityListPage } from '@workbasehq/plugins/console/ui'
export default entityListPage<typeof task>('task', {
  title: 'tasks.list', layout: ['status', 'owner', 'project', 'due'],
  filters: ['status', 'owner', 'done', 'due', 'estimate'],
  views: [
    { id: 'mine', title: 'tasks.views.mine', default: true,
      where: { owner: { me: true }, done: { eq: false } }, sort: { key: 'due', direction: 'asc' } },
    { id: 'closing', title: 'tasks.views.closing', where: { due: { period: 'this_month' } } },
  ],
})
```

Add each view title to every `locales/<lang>/ui.json` and run `bun run check:ui`.
`owner: { me: true }` means the records of the referenced entity that are linked to
the signed-in account, so that entity needs an account link field and the role must
be able to read its own account. In `config.ts`, a policy limits that read to the
own row: `users: { staff: { where: { id: { eq: '$actor.id' } } } }`, together with
`read` permission on `users`. Without it the view is not offered. See
[the console UI contract](../../packages/plugins/console/ui/README.md#filters-and-views).

## Develop and deploy

`local:setup` creates private `.dev.vars` when it is missing; you can also copy
`.dev.vars.example` and set the secret yourself.
`bun run dev` (or `bun run dev:worker`) starts the Worker at
`http://127.0.0.1:9290`, checking and rebuilding `dist/console` through Wrangler's custom build command,
then serving those assets alongside the API. After editing UI sources, restart
Wrangler or run `bun run build:console` to rebuild them. Unauthenticated `/me`
returns JSON 401. For sign-in and sample data, follow [Local start](#local-start).

There are no seeded accounts. Plain Wrangler domain migrations alone do not
initialize the SDK/plugin tables; `local:setup` runs the SDK migration
orchestration for a complete local database. The template supplies `bun run migrate:remote` for a configured
remote `DATABASE_ID`, using `runtime.ts`.

For deployment, copy `deploy.env.example` to private `.env`. Configure
`CLOUDFLARE_DEFAULT_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, stable `BETTER_AUTH_SECRET`,
`WORKBASE_RESOURCE_PREFIX`, and an authorized
`EMAIL_FROM` (or a dev/test mailbox token), plus `WORKBASE_OPS_TOKEN`.
Set `WORKBASE_PUBLIC_HOSTNAME` to a literal bare hostname such as `app.example.test`:
the SDK derives its HTTPS origin and attaches a Cloudflare Custom Domain, managing
DNS and the certificate. The raw hostname is validated without normalization and
must use only lowercase ASCII `[a-z0-9.-]`; no scheme, port, path,
trailing dot, embedded whitespace, IP, wildcard or placeholder is allowed. Punycode
labels/TLDs are accepted. Configure each environment's hostname explicitly.
Alternatively, without a custom hostname, set `AUTH_BASE_URL` to an exact HTTPS
origin (for example workers.dev). Only this fallback expands `{stage}`, including
`prefix-pr-N` previews. Only an unset `WORKBASE_PUBLIC_HOSTNAME` means no public
hostname; an empty or whitespace-only set value is rejected. Blank `AUTH_BASE_URL`
values are unset; at least one input is required.
A supplied hostname wins over a differing or malformed fallback with one warning;
invalid hostnames fail. Existing scaffolds must replace the removed hostname env
variable and `domain` option with `WORKBASE_PUBLIC_HOSTNAME` and `publicHostname`;
legacy inputs fail with typed migration diagnostics, without an alias.
`WORKBASE_OWNER_EMAIL` is a manual login address, not a seed or authorization grant. Registration is open for first sign-in; self-service
organization creation is disabled. Follow [first-owner onboarding](onboarding.md)
to sign in, provision through ops and invite staff without real mail on dev/test.

Run `bun x --no-install sst install` to fetch providers and generate provider types; this step needs
network access. Commit authored files and generated artifacts before deployment.
Then run:

```sh
bun run deploy --stage <stage>
```

The deploy script checks, then runs SST. Its thin `sst.config.ts` rebuilds the
console (also for direct `sst deploy`) and passes `configPath: './runtime.ts'`
and `assetsDir: './dist/console'` to SDK `provision()`. The provisioner sets
`htmlHandling: 'none'`, `notFoundHandling: 'none'` and `runWorkerFirst: true`
so the Worker handles SPA fallback and auth/API routes.
Provisioning applies SDK → plugin → Instance migrations before upload. See the
[infra contract](../../packages/core/src/infra/README.md) for state, bindings and
migration guarantees. In staging, native Worker requests redirect to the canonical
`AUTH_BASE_URL` binding derived from the resolved public origin; that origin must
be reachable and must not redirect to itself.

SST uses the account-level shared `sst-state` R2 bucket. Arrange account/state
access before deployment; resource/stage prefixes do not isolate that bucket.
Keep app/prefix/stage/secret stable across redeploys. Production retains/protects
resources. Remove disposable stages with `bun run remove --stage <stage>` after
acceptance. Live deployment and remote acceptance require the operator's account.
No preview workflow or deployment wrapper is included in this template.

The generated `.mcp.json` registers `workbase_config` for local V3 authoring,
plus separate data and ops MCP servers with environment-only credentials. Data
uses `WORKBASE_TOKEN` and `WORKBASE_ORG_ID`, with read-only mode by default; ops
uses `WORKBASE_OPS_TOKEN` and optional mailbox inputs. Both remote servers use
`WORKBASE_BASE_URL`, for example `https://app.example.test`. A separately launched
MCP client must set this to the resolved origin itself (`https://<WORKBASE_PUBLIC_HOSTNAME>`
or the expanded `AUTH_BASE_URL` fallback); it does not inherit the deploy environment.
Mailbox variables have empty defaults so they can be omitted in production. See [onboarding](onboarding.md)
and keep credentials private.

## V3 changes through MCP

After installing the SDK dependencies, start `workbase_config` from
the Instance directory. It runs `workbase config --root .` without API credentials
or optional environment variables. Existing Instances must merge this entry from
the template manually because init never overwrites `.mcp.json`.

For a fresh scaffold, call `initialize_instance` with the Instance selector and
`mode: "preview"`, review the plan, then call `mode: "apply"` with the returned
`planHash`. Preview writes nothing; apply publishes the initial schema, migration,
OpenAPI and access artifacts locally. Shell generation remains an alternative.

Use `inspect_schema` with the Instance selector, then `propose_composition` with
`instance`, the inspected `baseRevision`, and `changes`. Use `set_plugin` to add a
built-in plugin or replace its options (including plugin `console` to enable the
console), and `set_interactive` to set interactive login. Access authoring uses
`set_system_access` for a role's system grants, `set_entity_access` for a role's
entity access, and `set_account_link` for an entity's invitation role. Composition
and access kinds can share a proposal; `propose_change` also accepts these kinds.
Keep legacy changes separate.

Continue with `validate` → `preview_migration` → `apply_to_disposable` → `promote`.
Pass the returned `proposalId` each time; `promote` also takes `expectedRevision`
from inspection. Review validation requirements and previewed sources, access locks
and plugin SQL before disposable verification. Input or dependency changes require
validation and verification again. Promotion writes local sources, regenerated
access locks and, for access edits, an existing OpenAPI artifact. It preserves the
domain revision and migration history and does not deploy or apply to a live DB.
Managers use this approved MCP/PR process and do not edit code directly. Review
and commit promoted files, then deploy through the normal SDK migration engine.

V3 domain-change promotion is unsupported (`v3_promote_unsupported`). Physical
schema changes require reviewed source edits and migration generation. Custom
plugins/commands, plugin removal and role definitions also require reviewed source
changes. See [composition and access inputs](mcp-composition.md).

Remote acceptance covers schema compatibility, console assets under CSP, HTTPS
login, organization creation, permitted and denied writes, redeploy/data retention,
queue/cron and stage removal. The SDK pack gate's V3 template smoke verifies
installed candidate bytes and the local generation/check/Instance-build/migration path;
it does not deploy or prove remote acceptance.
