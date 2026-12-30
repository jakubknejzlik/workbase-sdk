# D1 rows-read guard

Cloudflare D1 bills `meta.rows_read` (rows *scanned*), which can far exceed rows returned. The SDK's
query cost estimate (`QueryCost`) and billed rows read are separate signals; this guard covers the latter.
See [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/). Related budgets: #301, #322, #324.

## Per-operation measurement

`executeQuery` sums `meta.rows_read` across **all** statements of an operation and emits it as `rowsRead`
in the `query` log event, next to `resultRows`, `statementCount` and `estimatedCost`. No SQL, bindings or
customer data are logged. Consumers (Cleaning, Infodental) get this for free through the shared query path.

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
| `scheduled-relay-poll` | 2 | 2 | 0 / 0 | 5 | 288 per day per environment |

`list-total` and `dashboard-count-by-status` read the whole filtered table, so they are the first to watch as
data grows. Interactive call volume depends on users; no production telemetry was collected for this baseline.

## Background polling and scheduled reads

These are also measured by the fixture. They have no absolute baseline yet, so the suite only requires that
their rows read do not grow with domain data; take absolute values from the CI artifact.

| Report name | Code path | Call volume |
| --- | --- | --- |
| `poll-organization` | `useOrganization` (`packages/frontend-console/src/api/queries.ts`) → `GET /me?scope=organization` | every 2 s per visible tab |
| `poll-capabilities` | `useCapabilities` (same file) → `GET /o/:org/capabilities` | every 30 s per visible tab |
| `poll-console-model` | `useRuntimeModel` (`packages/frontend-console/src/api/runtime-model.ts`) → `GET /o/:org/console-model` | every 30 s per visible tab |
| `scheduled-cron-tick` | `runWorkflows` (`packages/core/src/workflow-runtime.ts`) and `scheduledRelay` (`packages/core/src/relay.ts`: webhook dispatch, audit relay, `relayMetrics`), idle | 288 per day per environment |
| `queue-consume-event` | `consumeEvents` (`packages/core/src/event-delivery.ts`), already cleaned-up event | per queued audit event |

Not measured: the workflow detail poll (`useWorkflowPolling` in `packages/frontend-console/src/api/workflows.ts`,
every 3 s while a run is open, visible and not finished), and cron or queue work with pending runs, holds or
events. The sample fixture registers no workflow. `useBuild` polls the `/build.json` asset every 30 s.

## Dashboard and alert (owner action)

Production configuration is out of scope for this change. To enable:

1. Cloudflare dashboard → Workers & Pages → D1 → *database* → Metrics: *Rows read* (per database; use one
   database per environment so staging and production are separate). Investigate link:
   `https://dash.cloudflare.com/?to=/:account/workers/d1/databases/<database_id>/metrics`.
2. Query script: `CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… bun scripts/d1-rows-read.ts 7`
   (`scripts/d1-rows-read.ts`, GraphQL `d1AnalyticsAdaptiveGroups`) prints daily rows read per `databaseId`
   with the ratio to the trailing median and a `warn`/`page` level.
3. Notifications → Add → *Usage-based billing* / D1 usage notification per environment, plus a GraphQL
   Analytics check (`d1AnalyticsAdaptiveGroups`, `sum { rowsRead }`, dimension `databaseId`) comparing the
   daily total to the trailing 7-day median.
4. Thresholds (starting point, adjust from the baseline): warn at 1.5× the trailing 7-day median daily rows
   read, page at 3×, or any single hour above 5× its median.
5. Responder: the Workbase SDK maintainer on call (repository owner). First step on a signal: filter the
   `query` log events by `rowsRead` / `resultRows` to find the operation, then `EXPLAIN QUERY PLAN`.
6. Verify in staging by running the perf suite's regression scenario against the staging D1 and confirming
   the metric and notification fire. Not performed in this PR (no Cloudflare access): the operator verifies the hosted signal in the authorized test environment after merge and records it on the issue.

## Index changes

Do not add blanket indexes. For a proposed index, record rows_read before/after from the perf report, the
`EXPLAIN QUERY PLAN` diff, and the extra write cost (rows written per insert/update from `meta.rows_written`).
