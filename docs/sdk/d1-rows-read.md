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

Background polling/scheduled work is not part of the fixture; add any such read path as an operation
(or run it through `executeQuery`) so it is measured the same way.

## Baseline

Fill from `WORKBASE_PERF_REPORT=1 bun run test:perf` (to be recorded from the first CI/staging run; the
author sandbox cannot start the Workers test pool, so the initial budgets are conservative analytic
ceilings, not measured values):

| Operation | rows_read @100 | rows_read @1000 | returned | statements |
| --- | --- | --- | --- | --- |
| _record from report_ | | | | |

## Dashboard and alert (owner action)

Production configuration is out of scope for this change. To enable:

1. Cloudflare dashboard → Workers & Pages → D1 → *database* → Metrics: *Rows read* (per database; use one
   database per environment so staging and production are separate). Investigate link:
   `https://dash.cloudflare.com/?to=/:account/workers/d1/databases/<database_id>/metrics`.
2. Notifications → Add → *Usage-based billing* / D1 usage notification per environment, plus a GraphQL
   Analytics check (`d1AnalyticsAdaptiveGroups`, `sum { rowsRead }`, dimension `databaseId`) comparing the
   daily total to the trailing 7-day median.
3. Thresholds (starting point, adjust from the baseline): warn at 1.5× the trailing 7-day median daily rows
   read, page at 3×, or any single hour above 5× its median.
4. Responder: the Workbase SDK maintainer on call (repository owner). First step on a signal: filter the
   `query` log events by `rowsRead` / `resultRows` to find the operation, then `EXPLAIN QUERY PLAN`.
5. Verify in staging by running the perf suite's regression scenario against the staging D1 and confirming
   the metric and notification fire. This verification has **not** been performed here (no staging access).

## Index changes

Do not add blanket indexes. For a proposed index, record rows_read before/after from the perf report, the
`EXPLAIN QUERY PLAN` diff, and the extra write cost (rows written per insert/update from `meta.rows_written`).
