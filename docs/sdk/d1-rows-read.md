# D1 rows-read guard

Cloudflare D1 bills `meta.rows_read` (rows *scanned*), which can far exceed rows returned. The SDK's
query cost estimate (`QueryCost`) and billed rows read are separate signals; this guard covers the latter.
See the Cloudflare D1 pricing documentation. Related budgets: #301, #322, #324.

## Per-operation measurement

`executeQuery` sums `meta.rows_read` across **all** statements of an operation and emits it as `rowsRead`
in the `query` log event, next to `resultRows`, `statementCount` and `estimatedCost`. No SQL, bindings or
customer data are logged. Applications built on the SDK get this for free through the shared query path.

## Automated check

```sh
bun run test:perf                      # budgets + deliberate-regression checks
bun run test:perf --reporter=default   # under an AI agent: vitest otherwise hides output of passing tests
```

Every run prints one `perf {...}` line per operation and fixture size (`name`, `size`, `rowsRead`,
`resultRows`, `statements`). No flag is needed.

Fixture: synthetic org with 10 clients and 100 / 1000 jobs, plus as many delivered webhook rows
(`packages/core/test/perf/rows-read.test.ts`). Operations: first page, relation labels (`include`), filtered
list, search, `includeTotal`, a dashboard count widget and the webhook part of the cron relay. Each has an
explicit budget per size in `packages/core/test/perf/rows-read-budget.ts`: the measured baseline plus 20 %
(at least 2 rows). The suite also proves the budget trips for a regression with constant visible results
(full scan, repeated reads) and fails closed when D1 reports no `rows_read`. It also runs in the normal
`vitest run`.

CI (`SDK CI` → *D1 rows-read perf check*) prints the report, asserts the deliberate regressions trip the
budget (`perf-regression-tripped` lines) and uploads `d1-rows-read-*` (`perf-report.json`, `perf.log`).

## Baseline

Measured in the Workers test pool (local D1) on `wr/427` with `main` merged, recorded in Clarification 2 of
issue #427. The CI artifact holds the values for the exact revision under test. Returned page rows follow from
the fixture; the report prints them as `resultRows`.

| Operation | rows_read @100 | rows_read @1000 | returned @100 / @1000 | statements | call volume |
| --- | --- | --- | --- | --- | --- |
| `list-first-page` | 21 | 21 | 20 / 20 | 1 | per list view or page change |
| `list-relation-labels` | 113 | 113 | 20 / 20 | 2 | per list view with relation labels |
| `list-filtered` | 61 | 61 | 20 / 20 | 1 | per filter change |
| `list-search` | 100 | 141 | 15 / 20 | 1 | per search request |
| `list-total` | 121 | 1021 | 20 / 20 | 2 | per list view that shows a total |
| `dashboard-count-by-status` | 106 | 1006 | 1 / 1 | 2 | per widget per dashboard load |
| `scheduled-relay-poll` | 2 | 2 | see report | 5 | 288 per day per environment |

`list-total` and `dashboard-count-by-status` read the whole filtered table, so they are the first to watch as
data grows. Interactive call volume depends on users; no production telemetry was collected for this baseline.

## Background polling and scheduled reads

Baselines from [SDK CI run 52803740603](https://github.com/jakubknejzlik/workbase-sdk/actions/runs/52803740603)
(head `05a1088a`), which also confirmed the seven baselines above
unchanged. Rows read and statements are identical at 100 and 1000 rows. Each has an explicit budget by the
same rule (baseline plus 20 %, at least 2 rows) and must not grow with domain data. Rows returned by D1 across
all statements of each background path (`resultRows`) are in the CI report; they are not yet recorded here.

| Report name | rows_read @100 / @1000 | statements | budget | Code path | Call volume |
| --- | --- | --- | --- | --- | --- |
| `poll-organization` | 9 / 9 | 5 | 11 | `useOrganization` (`packages/frontend-console/src/api/queries.ts`) → `GET /me?scope=organization` | every 2 s per visible tab |
| `poll-capabilities` | 9 / 9 | 5 | 11 | `useCapabilities` (same file) → `GET /o/:org/capabilities` | every 30 s per visible tab |
| `poll-console-model` | 9 / 9 | 5 | 11 | `useRuntimeModel` (`packages/frontend-console/src/api/runtime-model.ts`) → `GET /o/:org/console-model` | every 30 s per visible tab |
| `scheduled-cron-tick` | 18 / 18 | 10 | 22 | `runWorkflows` (`packages/core/src/workflow-runtime.ts`) and `scheduledRelay` (`packages/core/src/relay.ts`: webhook dispatch, audit relay, `relayMetrics`), idle | 288 per day per environment |
| `queue-consume-event` | 0 / 0 | 1 | 2 | `consumeEvents` (`packages/core/src/event-delivery.ts`), already cleaned-up event | per queued audit event |

These paths are also measured at both sizes, with a synthetic one-step workflow registered by the test. They
have no baseline or budget yet (to be filled in from the CI artifact); only the no-growth check applies.

| Report name | rows_read @100 / @1000 | Code path | Call volume |
| --- | --- | --- | --- |
| `workflow-detail-poll` | pending CI | `useWorkflowPolling` (`packages/frontend-console/src/api/workflows.ts`) → `GET /workflows/:id`, pending run | every 3 s while an unfinished run is open in a visible tab |
| `cron-tick-pending` | pending CI | `scheduledRelay` with one due workflow run, webhook delivery and audit event | 288 per day per environment, depending on pending work |
| `queue-consume-pending` | pending CI | `consumeEvents` delivering an outbox row | per queued audit event |

Not measured: cron work with expired capacity holds, and larger pending backlogs. `useBuild` polls the
`/build.json` asset every 30 s.

## Dashboard and alert (owner action)

Production configuration is out of scope for this change. To enable:

1. Cloudflare dashboard → Workers & Pages → D1 → *database* → Metrics: *Rows read* (per database; use one
   database per environment so staging and production are separate). Investigate link:
   `https://dash.cloudflare.com/?to=/:account/workers/d1/databases/<database_id>/metrics`.
2. Query script: `CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… bun scripts/d1-rows-read.ts 7`
   (`scripts/d1-rows-read.ts`, GraphQL `d1AnalyticsAdaptiveGroups`) prints one line per `databaseId`: the last
   complete UTC day (`latest`), its ratio to the median of the 7 days before it and an `ok`/`warn`/`page` level
   (`no-baseline` without earlier days). The partial current day is shown as `today` and is not classified.
3. Notifications → Add → *Usage-based billing* / D1 usage notification per environment, plus a GraphQL
   Analytics check (`d1AnalyticsAdaptiveGroups`, `sum { rowsRead }`, dimension `databaseId`) comparing the
   daily total to the trailing 7-day median.
4. Thresholds (starting point, adjust from the baseline): warn at 1.5× the trailing 7-day median daily rows
   read, page at 3×, or any single hour above 5× its median.
5. Responder: the Workbase SDK maintainer on call (repository owner). First step on a signal: filter the
   `query` log events by `rowsRead` / `resultRows` to find the operation, then `EXPLAIN QUERY PLAN`.
6. Verify the hosted signal as described below. Not performed in this PR (no Cloudflare access): the operator
   does it in the authorized test environment after merge and records it on the issue.

### Verifying the signal (operator)

Use a new, disposable D1 database in the authorized test account. Never use a production or application
database. Do not use the perf suite: it runs only on local D1 and its seed deletes data. The run takes three
UTC days, because the script compares complete days.

```sh
export CLOUDFLARE_ACCOUNT_ID=…   # test account
export CLOUDFLARE_API_TOKEN=…    # D1:Edit and Account Analytics:Read
db=workbase-rows-read-signal
q='SELECT COUNT(*) FROM signal WHERE n % 7 = 3'   # unindexed: scans all 100000 rows

# Day 1: create the database (note the printed database_id), then one scan as the baseline.
bun x --no-install wrangler d1 create $db
bun x --no-install wrangler d1 execute $db --remote --command "CREATE TABLE signal(n INTEGER)"
bun x --no-install wrangler d1 execute $db --remote --command "WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM s WHERE n<100000) INSERT INTO signal SELECT n FROM s"
bun x --no-install wrangler d1 execute $db --remote --json --command "$q"   # meta.rows_read is about 100000

# Day 2: the controlled spike.
for i in $(seq 20); do bun x --no-install wrangler d1 execute $db --remote --command "$q"; done

# Day 3: check the signal, then clean up.
bun scripts/d1-rows-read.ts
bun x --no-install wrangler d1 delete $db
```

Expected on day 3: the line for that `database_id` has `latest.rowsRead` of at least 2000000, `ratio` of at
least 3 and `level` `page`. Record that line on the issue. If the notification from step 3 could be configured
for the test account, also record whether it fired.

## Index changes

Do not add blanket indexes. For a proposed index, record rows_read before/after from the perf report, the
`EXPLAIN QUERY PLAN` diff, and the extra write cost (rows written per insert/update from `meta.rows_written`).
