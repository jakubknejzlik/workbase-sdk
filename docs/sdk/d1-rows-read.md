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
bun run test:perf                         # budgets + deliberate-regression checks
WORKBASE_PERF_REPORT=1 bun run test:perf  # also prints one `perf {...}` line per operation and size
```

Fixture: synthetic org with 10 clients and 100 / 1000 jobs (`packages/core/test/perf/rows-read.test.ts`).
Operations: first page, relation labels (`include`), filtered list, search, `includeTotal`, and a dashboard
count widget. Budgets live in `packages/core/test/perf/rows-read-budget.ts`. Flat operations must not grow
with table size; proportional ones are capped at a multiple of the table. The suite also proves the budget
trips for a regression with constant visible results (full scan, repeated reads) and fails closed when D1
reports no `rows_read`. It also runs in the normal `vitest run`.

Background/scheduled reads: the only D1 reads outside request handlers are the `*/5 * * * *` relay
(`scheduledRelay` in `packages/core/src/relay.ts`: `dispatchWebhooks`, audit relay, `relayMetrics` in
`packages/core/src/ops.ts`, `outboxStats` in `packages/core/src/audit.ts`) and workflow runs
(`packages/core/src/workflow-runtime.ts`, started from the same cron). The fixture measures
`scheduled-relay-poll` (webhook dispatch + relay metrics, with delivered history growing with fixture size)
through a counting D1 wrapper. `grep -rn "scheduled\|setInterval\|alarm(" packages/*/src` found no other
polling. Workflow-run reads are keyed by run id and are not yet in the fixture.

CI (`SDK CI` → *D1 rows-read perf check*) prints the report, asserts the deliberate regressions trip the
budget (`perf-regression-tripped` lines) and uploads `d1-rows-read-*` (`perf-report.json`, `perf.log`).

## Baseline

Fill from `WORKBASE_PERF_REPORT=1 bun run test:perf` (to be recorded from the first CI/staging run; the
author sandbox cannot start the Workers test pool, so the initial budgets are conservative analytic
ceilings. They must be replaced by budgets derived from the first CI `perf-report.json` artifact; the PR
quotes the measured numbers and run URL):

| Operation | rows_read @100 | rows_read @1000 | returned | statements |
| --- | --- | --- | --- | --- |
| _record from report_ | | | | |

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
