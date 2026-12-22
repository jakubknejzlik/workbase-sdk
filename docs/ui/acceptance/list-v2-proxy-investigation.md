# #271 preview HTTP 500 investigation

## #234 transport correction (2026-11-23)

The root, MCP package and consumer-facing standalone template now pin the exact
published Wrangler **4.129.1**, with its declared Miniflare
**5.20260907.0-alpha** and workerd **1.20260907.1**. This is the first release
containing upstream [#15252](https://github.com/cloudflare/workers-sdk/pull/15252).
There is no local Wrangler vendor patch or SDK handler retry.

The installed `wrangler-dist/ProxyWorker.js` uses `attemptUserWorkerFetch` to
retry only rejected GET/HEAD fetches against the same UserWorker origin, for at
most three attempts. It reports successful recovery with the official
`ProxyWorker: ... recovered on attempt ... after a dropped connection to the UserWorker`
warning. Received HTTP 500 responses and response-processing exceptions are not
retried. The installed CLI's DevEnv handles `Error inside ProxyWorker` by logging
`the affected request failed; the dev server continues` without a fatal error
event. This replaces the old exact-message ProxyController short-circuit.

The six contracts in `scripts/test/wrangler-proxy.test.ts` evaluate the actual
installed ProxyWorker with controlled fetch rejection, forward its reports to a
running installed ProxyController/DevEnv, and fetch the same live session after
exhaustion, POST rejection and a received-response stream-read throw. All six
pass on unpatched 4.129.1; four fail on base 4.126.0 plus its patch (GET recovery,
HEAD recovery, three-attempt exhaustion and non-fatal response-processing report).
The SDK 500 control throws from a test-only extension of the real SDK app and
checks one SDK entry, unchanged status/body/correlation header, and no retry.
The fixture does not edit installed packages or production handlers.

Triage8 remains diagnostic: A0 had 87 internal HTTP 500s; A1's scratch hunk A
recovered 123 upstream rejections with zero internal HTTP 500s. Its separate
outer client `ECONNRESET` counts remain A0 10 / A1 13, with no ProxyWorker attempt,
SDK entry or HTTP status. Their cause is unproven and outside this correction.
The hypothesis of a keep-alive reuse race near Node's five-second timeout is
not established by those counts.

Local acceptance retains the original assertions, retries, timeouts and HTTP 500
observer. Official transport recovery warnings are counted and published; they
do not independently make acceptance red. Real HTTP 500s and unrecovered errors
remain failures. Local results do not clear the technical hold on #234 / PR #256:
the fix still needs review, acceptance, merge into the release head and a new
full mandatory CI green on the final #256 head. CI 45165798417 attempt 1 remains
authoritative red until then.

## Historical observations (Wrangler 4.126.0)

Goal B is separate from the native-popup/readiness change. The underlying
connection-loss cause remains **unproven**. No causal runtime fix is claimed.

The retained 2026-11-20 trace records navigation at 13:06:49.736Z and the SDK
stylesheet request returning 500 at 13:06:49.745Z (23.87 ms, other 32 responses
200). Seven popup checks subsequently passed; the selectFocused caret check
failed at 13:06:54.137Z. Teardown began at 13:06:54.461Z and the native worker
exited at 13:06:54.479Z, code 0, expectedStop. Cleanup cannot have caused a response
4.716 seconds earlier. The native worker started at 13:01:57.881Z, about 292
seconds before the failed request. This was not its initial page load.

Worker log line 6023 records `A local preview request disconnected.` The installed
Wrangler 4.126.0 patch emits this only for `Network connection lost.`. The active
ProxyController loads `wrangler-dist/ProxyWorker.js`; its supplied TypeScript
source is `templates/startDevWorker/ProxyWorker.ts`. Do not confuse this with the
older embedded ProxyWorker used by remote bindings. The active worker queues
requests until `play` supplies proxyData. LocalRuntimeController supplies it after
Miniflare readiness. Its catch handles downstream fetch/response-processing
errors, reports the error if the downstream origin still matches, then rejects
the response. A changed/paused downstream has a separate GET/HEAD requeue path.
The patch suppresses server termination; it does not make the failed request
successful. None of these observations identify a socket, reused connection,
transport close reason, or the origin of the disconnect.

There is no recorded reload, native restart, or native exit before the failure.
The warning is consistent with a failed request against the current downstream
origin, not proof of a restart or a worker-not-ready condition. Connection reuse
and transient transport failure remain unproven; packet/socket evidence is absent.
Resource samples do not establish exhaustion. Missing historical evidence is not
reconstructed and no concurrency attribution is made.

The targeted start/load diagnostic used W29_PORT=20129, 10 fresh runtime starts,
10 sequential full console navigations per start, and the existing successful
`/health` readiness check. It recorded stdout readiness, health attempts/success,
and browser request/response timestamps. Result: **100 loads, zero HTTP 500s**.
The browser navigated immediately after setup returned, without a new sleep,
retry, or extra readiness condition. The first request followed health readiness
by approximately 23–44 ms. This finite negative result does not prove a fix or
exclude an intermittent failure in a longer-lived runtime.

The Goal B harness change observes all pages in the test's browser context. Any
HTTP 500 fails acceptance and attaches timestamp, method, URL, status, and body
(or an explicit unavailable reason). The functional manifest also records the
failure. A separate diagnostic regression verifies an auxiliary-page 500 is
rejected and its body retained; it is not part of the 147 acceptance cases.
There are no request retries, proxy patch changes, or runtime readiness changes.

A later supplementary popup diagnostic on the reserved second port 20229 failed
at B-normal iteration 20: the initial console document returned a real HTTP 500,
and the select was absent. Its worker log records that response, two local
reloads, and a crash warning. Native events record unexpected SIGKILL exits at
13:36:17.846Z and 13:36:18.173Z, replacements at 13:36:17.847Z and
13:36:18.175Z, and owned teardown beginning only at 13:36:22.744Z. There is no
preview-disconnect warning in this runtime. The sender/reason of SIGKILL and the
relationship of the response to the reloads are unproven; untimestamped log lines
cannot supply missing timing. The diagnostic overlapped local SDK-pack work,
which is context, not proof of causality. This failed diagnostic is retained and
is not counted as a passing probe or merged into the 100-load startup result.
Its response body/browser trace was not retained by that scratch probe; this is
an explicit evidence gap. Subsequent diagnostic collection retains HAR/error
artifacts and runs serially after builds. No restart-based or connection-reuse
root cause is claimed for either occurrence.

## #404 wrangler dev vs direct Miniflare (status: offline step only)

Base commit: `bd2d434` (`main`). No product, harness, test-oracle or tolerance
change; no retries added.

### AC1 offline qualification (done)

`cd packages/frontend-console && bunx --no-install playwright test -c playwright.list-v2.config.ts --list`
loads the config, `e2e/runtime/setup.ts` and the diagnostics through the normal
Playwright loader with no `.esm.preflight` module errors and reports
`Total: 276 tests in 1 file`. Never anchor `--grep` with `^`; select cells by
unanchored title text (e.g. `--grep "cs 1280"`) and confirm with `--list` first.

Contextual-delete cells: `DETAIL_CONTEXT_CAPTURES=<dir> bunx --no-install playwright test -c playwright.detail-context-actions.config.ts --list`
loads without loader errors and returns `Total: 8 tests in 1 file` (en/cs x
1440/1280/900/390); `--grep "en/1280"` and `--grep "cs/1280"` each select exactly 1
test. The spec needs `DETAIL_CONTEXT_CAPTURES` and `dist/build-meta.json` whose
`sourceCommit` equals `HEAD`.

### AC2-AC5 reproduction (runs in CI, not in the author sandbox)

The author sandbox denies loopback (`connect EPERM 127.0.0.1:19429`), so the runs
execute in the dedicated non-required GitHub Actions workflow
`.github/workflows/proxy-investigation.yml` on the PR head. It runs
`bun run test:proxy-investigation <dir> 10` (`scripts/proxy-investigation.ts`),
which builds the console itself and then, per cell, runs sequentially with
`--retries 0 --workers 1`:

- `--list --grep "en/1280"` and `--grep "cs/1280"` must each be exactly 1 test
  (checked before any counted run; no `^` anchor).
- Arm A: `playwright test -c playwright.detail-context-actions.config.ts --grep <cell>`
  with `setup.ts` unchanged (`wrangler dev`).
- Arm B: same command with `W29_ARM=miniflare`; `setup.ts` then spawns
  `e2e/runtime/direct-miniflare.ts`, which bundles the same fixture to a fixed
  `bundle/` path with `wrangler deploy --dry-run --outdir` and serves it through
  Miniflare/workerd directly (no ProxyWorker). Same `/health` readiness loop
  (200 x 100 ms = ~20 s) as arm A; runs failing it are reported as `excluded`.
- Test assertions and oracles are unchanged; arm A behaviour is unchanged.

Per-arm/cell counts (pass / fail / HTTP 500 / excluded) are printed in the job log
and in `summary.json`; failing runs keep `worker.log`, process events and traces
as the `proxy-investigation-*` artifact (UserWorker-side output for AC4).

#### Run 50114842340 (inconclusive)

Job `proxy-investigation` on PR #405 head `d93e16d4383ce0aaa2edf121adbcb300b75dbd23`;
`summary.json` names commit `8ad40004cd45c01d828a46acdef74c4d590e75ff`. 10 runs per
arm/cell, no retries.

| Arm / cell | pass | fail | HTTP 500 | excluded |
| --- | --- | --- | --- | --- |
| A en/1280 (wrangler dev) | 10 | 0 | 0 | 0 |
| A cs/1280 (wrangler dev) | 10 | 0 | 0 | 0 |
| B en/1280 (direct Miniflare) | 0 | 0 | 0 | 10 |
| B cs/1280 (direct Miniflare) | 0 | 0 | 0 | 10 |

Arm A did not reproduce the 500, so there is no UserWorker-side error. All 20 B runs
were excluded: the runtime never started (`MiniflareCoreError [ERR_VALIDATION]`,
miniflare 5.20260907.0-alpha) because worker options were passed at top level instead
of inside `workers: [...]`. The run is inconclusive. Fix: worker options moved into
`workers: [...]` in `direct-miniflare.ts`; `proxy-investigation.ts` now exits non-zero
when an arm/cell has 0 counted runs. Results on the new head are quoted from its CI log.

Results (to be quoted from the CI job log on the exact PR head; run link added
after the job completes):

| Arm / cell | pass | fail | HTTP 500 | excluded |
| --- | --- | --- | --- | --- |
| A en/1280 | - | - | - | - |
| A cs/1280 | - | - | - | - |
| B en/1280 | - | - | - | - |
| B cs/1280 | - | - | - | - |

Decision: A >= 1 failure and B = 0 means the dev proxy layer (AC3); both failing
means capture the UserWorker-side error from the artifact (AC4).
