# Live Model Testing

Live tests exercise the actual OMP runtime and Linewise workbench against a provider. They are opt-in, run locally on demand, never run in fork CI, and are not a release gate. See [QUALITY.md](../QUALITY.md) and [development.md](development.md) for the deterministic/native gates.

## Model Tiers

Exact selectors are inputs, never inferred. Prices and capabilities are checked from the public OpenRouter catalog for OpenRouter models and OMP's local model catalog for availability; catalog snapshots are not a permanent support claim.

| Tier | Purpose                               | Example selector                                |
| ---- | ------------------------------------- | ----------------------------------------------- |
| `F`  | Free text/tool canary                 | `openrouter/nvidia/nemotron-3.5-lightning:free` |
| `FV` | Free vision canary                    | `openrouter/nvidia/nemotron-3.5-super-vl:free`  |
| `C`  | Cheap paid capability, bounded by USD | explicit paid selector                          |
| `H`  | Existing Copilot baseline             | `github-copilot/...`                            |

```sh
export VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-lightning:free'
export VS_OMP_LIVE_FREE=1
export VS_OMP_LIVE_REQUIRE_TOOLS=1
npm run live:doctor
```

`live:doctor` checks the exact OMP selector, the public catalog metadata, quiet-display availability, and finite budgets. It sends no prompt and uses no provider credentials. For the vision canary use the `...nemotron-3.5-super-vl:free` selector and `VS_OMP_LIVE_REQUIRE_IMAGES=1`.

## Scenario Tiers

`scripts/live-scenarios.mjs` is the manifest. Existing workflows are reused; the manifest adds selection and capability requirements rather than a second live suite.

- **Tier 0 — canary:** repository readout and one real tool loop.
- **Tier 1 — core chat/UX:** outside reads, questions, mixed questions, editor review, image formats, instructions.
- **Tier 2 — authority:** shell refusal, tasks, task graphs, web/browser/terminal, notebook, rename, symbols, code actions, delegation, composite readout/edit/refusal/stop.
- **Tier 3 — resilience:** mixed-session and mixed-history replay/compaction paths.

```sh
npm run live:smoke -- --model 'openrouter/nvidia/nemotron-3.5-lightning:free'
npm run live:matrix -- --tier free --models 'openrouter/...:free,openrouter/...:free'
npm run live:matrix -- --tier capability --model '<paid-selector>'
npm run live:matrix -- --cases=readout,editor
npm run live:matrix -- --all
```

`live:smoke` runs Tier 0 plus selected Tier 1 scenarios. `--tier free` selects supported Tier 0/1 scenarios; `--tier capability` selects Tier 2 and requires `VS_OMP_LIVE_USD_LIMIT`. Capability requirements that a catalog says a model lacks are reported as `model-capability`, not converted into a pass. The default matrix selection stays small; `--all` runs every workflow plus the composite case.

## Budgets

Limits are finite and per case unless noted:

- `VS_OMP_LIVE_REQUESTS` (default 16, maximum 20; `web-tasks` allows 32)
- `VS_OMP_LIVE_TOOLS` (default 32, maximum 48)
- `VS_OMP_LIVE_TOKENS` (default 2048, maximum 4096)
- `VS_OMP_LIVE_SECONDS` (default 90, maximum 180)
- `VS_OMP_LIVE_RUN_SECONDS` (default six times the prompt budget, maximum 1080)
- `VS_OMP_LIVE_USD_LIMIT` (optional, strictly positive, at most 1000)

USD accounting prefers provider-reported `usage.cost.total`; when that is absent it estimates from the cached catalog price and token counts and labels the source. A paid `--tier capability` run requires an explicit limit. The matrix stops scheduling after the aggregate limit is reached and passes the remaining amount into the next case. It does not retry, substitute a model, or silently escalate.

One attempt is one budget. Do not rerun an exhausted or failed attempt in place. Reports live under ignored, mode-0700 directories with mode-0600 files.

## Reports And Privacy

Each model gets a private JSON and Markdown report under `reports/live/matrix-<timestamp>/`, plus `summary.json`/`summary.md`:

```sh
npm run live:report -- reports/live/matrix-<timestamp>
```

Machine reports contain model identity and catalog capability, request/tool/token/latency/cost fields, scenario tier/classification, and UX screenshot names. Human Markdown is rendered from an allowlist. No report contains prompts, transcripts, credentials, auth headers, full provider payloads, private user paths, or unrelated profile data. Screenshots are synthetic-workbench evidence and remain private; they are not pixel-golden release gates.

## Failure Classes

Each scenario records one primary class:

- `product-regression` — a protocol, ownership, approval, Stop, cleanup, or UI invariant broke.
- `model-capability` — the model did not emit a usable tool sequence/structured answer, or the catalog says a required capability is absent.
- `provider-transient` — rate limit, timeout, unavailable model, or malformed provider response.
- `budget` — a finite request/tool/token/time/USD budget was exhausted.
- `infrastructure` — missing display, OMP auth/executable, browser, language provider, or disposable workspace.
- `ux-review` — semantic checks passed but human screenshot review found a visual/flow issue; file a scoped issue.

A `model-capability`, `provider-transient`, `budget`, or `infrastructure` result is never a green product pass.

Live test failures record a `model-capability` hint when the model's own tool call fails or it does not request the read authority the scenario requires. That hint is private and deleted after classification. A failure without a hint still defaults to `product-regression` and must be triaged.

## Live UX Evidence

For non-native-input live cases, `scripts/live-ux.mjs` connects to the disposable workbench after the scenario records a passing outcome. It asserts semantic invariants, opens the Session Info popover, and captures private transcript and context screenshots per scenario:

- one transcript, unique turns, one prompt row per turn, at most one answer, and an answer after its activity;
- tool cards nested in their activity group, with visible activity/tool labels;
- no horizontal transcript/workbench overflow;
- an idle editable composer with bounded height, a Send/Queue label, draft-dependent enablement, no stale Stop, explicit queued-follow-up controls, and the context control;
- Session Info cost, token usage and percentage, a bounded progress value, the optional compaction threshold, and viewport containment with no `NaN`/`Infinity`/`undefined`;
- explicit approval/question controls when present;
- unique terminal cards with one pane and output each, a command heading, and no stale live/truncated badge after completion;
- session-manager search and session rows when the manager is open.

These checks complement the deterministic/native suite. A screenshot mismatch alone is not a product failure without a semantic assertion or human triage. The lane is local and on-demand; hosted/periodic automation is out of scope. A paid-model certification claim remains a separate, budgeted run.

## Failure Triage

1. Read `summary.md` and the per-model report. Do not copy prompts, transcripts, raw tool output, credentials, or private paths into a public issue.
2. `model-capability`: inspect the private tool input. Invalid arguments, an unapproved command strategy, or a missing required tool call is model behavior, not a product failure. Keep the scenario result and note the observed limitation.
3. `product-regression`: review the exact assertion. A rerun is a new bounded run with a new report and budget, never an automatic retry. If the assertion reproduces, compare it with the deterministic test for that contract and file a scoped issue with the scenario, model, run id, and sanitized summary.
4. `provider-transient`, `budget`, or `infrastructure`: recheck the doctor, catalog, display, auth, and budget. These are never relabeled as a product pass.
5. `ux-review`: inspect the screenshot against the recorded semantic checks. File an issue only for a reproducible visual or flow defect; a screenshot alone is not a regression.
6. Keep the original report immutable. Record triage decisions in the issue or PR, not by rewriting private evidence.

## Scope

This lane proves that exact cheap/free models can exercise the real Linewise workbench with bounded evidence. It does not certify every provider/model, prove zero auxiliary requests, replace `npm run check` or native acceptance, or authorize paid spending. The supported path is local, on-demand execution in a disposable development environment; hosted/periodic automation is out of scope. Paid runs require a separate budget approval. Recheck catalog prices/capabilities at run preparation time.
