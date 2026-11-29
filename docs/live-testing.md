# Live Model Testing

Live tests exercise the actual OMP runtime and Linewise workbench against a provider. They are opt-in, never run in fork CI, and are not a release gate. See [QUALITY.md](../QUALITY.md) and [development.md](development.md) for the deterministic/native gates.

## Free OpenRouter Models

The live lane accepts an exact Copilot or OpenRouter selector. For cheap/free smoke runs, verify the current public catalog first:

```sh
export VS_OMP_LIVE_TESTS=1
export VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-lightning:free'
export VS_OMP_LIVE_FREE=1
export VS_OMP_LIVE_REQUIRE_TOOLS=1
npm run live:doctor
```

`live:doctor` fetches OpenRouter's public `/api/v1/models` catalog, requires the exact model, and checks free/tool/image capability flags. It does not send a prompt or use provider credentials. Catalog prices and availability change; recheck them for each run rather than treating this as a permanent support claim.

The free vision companion is:

```sh
export VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-super-vl:free'
export VS_OMP_LIVE_REQUIRE_IMAGES=1
npm run live:doctor
```

## Running The Existing Suite

The existing live workflows are provider-agnostic. Run one scenario with `test:live`, or run a matrix over the same workflows:

```sh
VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-lightning:free' \
VS_OMP_LIVE_CASE=readout \
npm run test:live

VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-lightning:free' \
VS_OMP_LIVE_CASES=readout,questions,editor,image-formats \
npm run live:matrix

VS_OMP_LIVE_MODEL='openrouter/nvidia/nemotron-3.5-lightning:free' \
npm run live:matrix -- --all
```

`live:matrix` runs each selected case in a fresh disposable workbench, writes a private aggregate report under `reports/live/`, and does not retry failures. It always sets `VS_OMP_LIVE_TESTS=1`; the model and budgets come from the environment. Each result is classified as `pass`, `budget` (request/tool/time budget exhausted), or `workflow` (a non-budget failure); the report summary counts budget exhaustion separately from workflow failures. Delegated task children are pinned to that same model so every provider request stays inside the tested identity and budget. The default matrix is the small `coreCases` set. `--all` includes the existing workflow suite plus the special `readout`, `shell`, `outside`, and `all` cases. Some workflows need tools, vision, a language provider, or a browser; unavailable capabilities must be classified, not treated as a product pass.

## Budgets And Observation

Use the existing finite limits:

- `VS_OMP_LIVE_REQUESTS` (default 16, maximum 20)
- `VS_OMP_LIVE_TOOLS` (default 32, maximum 48)
- `VS_OMP_LIVE_TOKENS` (default 2048, maximum 4096)
- `VS_OMP_LIVE_SECONDS` (default 90, maximum 180)
- `VS_OMP_LIVE_RUN_SECONDS` (default six times the prompt budget, maximum 1080)

One attempt is one budget. Do not retry an exhausted or failed attempt in place. Reports live under ignored, mode-0700 directories and must not contain credentials, auth headers, full prompts, full transcripts, or provider payloads. The aggregate matrix report contains only model/case/exit status and configured limits.

## Scope

This first slice proves that the existing real-model workflows can run on exact cheap/free OpenRouter models and that a free-model matrix can execute without provider secrets in the repository. It does not yet add the full semantic live UX/screenshot driver, USD accounting, or a hosted periodic lane described in issue #99. Those remain separate implementation slices.
