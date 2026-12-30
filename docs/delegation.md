# Delegated OMP Subagents

Status: **delegation with read, write, and edit child tools plus parent-reviewed mutations is enabled**. Linewise exposes the 17 tools in
[docs/tools.md](tools.md), including native `task` and the renamed VS Code
`workspace_task`. A child may use `read`, `write`, `grep`, and `glob` inside its
workspace, plus `edit`; writes and edits enter the parent review gate with an
opaque child session id. Shells, terminals, fetch, browser, ask, task, rename,
code actions, notebook edits, todo, and memory tools are refused before
execution. The parent turn shows a bounded child roster whose status is
reconciled from the runtime subagent lifecycle (`completed`, `failed`,
`aborted`); there is still no per-child Stop, independent child owner, or
separate child review.

This document is the ownership contract for the enabled slice and the remaining
enablement prerequisites. It does not treat upstream settings such as
`launch.enabled: false` as a security boundary.

## Pinned OMP surface

The reference is OMP **19.9.0** (ACP v1), matching the installed
`omp/19.9.0` binary and the upstream tag
[`v19.9.0`](https://github.com/can1357/oh-my-pi/tree/v19.9.0).

Linewise supplies a blocking `linewise-delegate` agent definition from its
extension package and rewrites native `task` calls to it. OMP 19.9 detaches
non-blocking agents as background jobs, which cannot safely retain the
parent-owned review scope; the blocking agent keeps child lifetimes synchronous.

Upstream's native `task` tool has two wire shapes
([`task/types.ts`](https://github.com/can1357/oh-my-pi/blob/v19.9.0/packages/coding-agent/src/task/types.ts)):

- batch: `{ context, tasks[] }`, where each item has at least
  `task`, `solutionSpace`, and optional `name`, `agent`, `outputSchema`,
  `schemaMode`, `tools`, `isolated`, `effort`, or `model` depending on settings;
- flat: one item-shaped call.

Linewise's VS Code task runner is now `workspace_task` with the strict schema
([`src/task-policy.ts`](../src/task-policy.ts)):

```ts
{
  name: string,
  source: string,
  timeout?: 1..120 | null,
  graph?: [{ id, name, source, dependsOn[], readiness? }] // 1..4
}
```

Native `task` is validated by
[`src/delegation-policy.ts`](../src/delegation-policy.ts), which accepts the
batch or flat shape but limits optional `tools` to `read`, `write`, `grep`, and
`glob`. The old
collision is removed: delegation-shaped `workspace_task` calls fail as
workspace-task validation errors, and workspace-task-shaped native `task` calls
fail as delegation validation errors.

## Current child boundary

| Surface                                | Current behavior                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native `task`                          | Accepted for a validating batch/flat shape and started from the active parent prompt without a second dialog because child mutations remain parent-reviewed.                                                                                                                                                                       |
| Child tools                            | The child guard identifies `context.agent.kind === "sub"` and allows only `read`, `write`, `grep`, `glob`, and `edit`, with paths resolved inside the child workspace; `write` and `edit` enter the parent review. Every other terminal, web, browser, ask, task, rename, code-action, notebook, todo, and memory call is blocked. |
| Internal URI reads                     | `read` rejects `agent://`, `history://`, `proc://`, `omp://`, `xd://`, and `file://` before filesystem resolution. `fetch` is a separate HTTP(S) tool, not a file/URI bridge.                                                                                                                                                      |
| File writes                            | `write` rejects scheme, selector, wrapper, and traversal targets before journal staging.                                                                                                                                                                                                                                           |
| Host file/terminal/permission requests | `HostTools` requires the active ACP session ID for terminals and rejects an unknown child ID; a guard-recorded child `read`/`write` is bridged to the active parent prompt and its write is journaled with child provenance. A terminal request from a child stays blocked.                                                        |
| Late requests                          | The same host checks reject a child request after the parent prompt's `finish()`; nothing can write or launch a terminal through the retired scope.                                                                                                                                                                                |
| Foreign session updates                | `applyNotification` drops any notification whose `sessionId` is not the connected ACP session, so it cannot alter the parent turn, usage, config options, or transcript.                                                                                                                                                           |

These are synthetic checks against the existing extension/ACP/runtime fixture.
No real child model request is made in the test suite.

## Parent/child identity and lifetime

Upstream child sessions have process-global agent IDs, `agent://<id>` saved
output, `history://<id>` transcripts, dot-qualified nested children, idle
parking, and revival. ACP also has a parent `sessionId`; a child is not a
separate ACP session in Linewise because Linewise owns one ACP connection,
one saved conversation, one `HostTools` scope, and one OMP process per window.

Linewise cannot currently represent:

- a child ACP identity or a child-specific owner;
- child liveness independent of the parent prompt;
- an idle/parked child that survives a parent turn;
- a child abort or revival that does not terminate the whole OMP process.

The extension's `session/update` handler also ignores non-parent session IDs.
The guard instead appends bounded child events (opaque session id plus the
runtime task id from the child session file) to a private per-prompt file, and
the parent turn stores a bounded child roster/transcript. This is diagnostic
data, not a second ACP transcript or child review.

## Tool and file authority

Upstream restricted children get the parent's already-imported extension
factories rebound to the child runtime, but "extension tools cannot widen the
restricted tool set or replace built-ins" ([extension loading, restricted
children](https://github.com/can1357/oh-my-pi/blob/v19.9.0/docs/extension-loading.md#restricted-children-and-revival)).
Linewise now uses that rebinding to identify the child in the guard instead of
letting the child inherit the parent default set:

- `session_start` sets the child active tools to `read`, `write`, `grep`,
  `glob`, and `edit`.
- `tool_call` sees `context.agent.kind === "sub"` and refuses every tool outside
  that set before execution.
- `read`, `write`, `grep`, and `glob` paths are resolved with the same canonical
  workspace/private-artifact checks as the parent; outside-root reads and
  searches are refused instead of prompting. `write` and `edit` use the parent
  journal, path capture, private-path refusal, and host mutation exchange.

A child `write` reaches `HostTools` through the existing ACP text-file request.
The guard records the child session id in its private event file, and
`HostTools` maps that exact id to the active parent prompt. The parent journal
then records `provenance.child` and the write stays pending for parent
Keep/Discard. A child `edit` follows the same route through `native-edit`; no
mutation is attributed to the child as a separate owner. A child never owns a
separate review or Keep/Undo surface. Terminal, fetch, browser, and other
mutation routes remain blocked.

## Approval attenuation

OMP forces `tools.approvalMode: "yolo"` for ordinary headless subagents so they
can run without a UI ([`executor.ts`](https://github.com/can1357/oh-my-pi/blob/v19.9.0/packages/coding-agent/src/task/executor.ts)).
Upstream states that user `tools.approval` policies still apply, but a child is
not in front of the Linewise approval surface.

Linewise's `rules` / `ask` / `Allow All` / `YOLO` setting is a command
permission mode, not a general child-authority grant. In this slice:

- the parent native `task` call is accepted under the active prompt; it does not
  open a second dialog;
- child `write` and `edit` requests are routed to the parent review journal, so
  the parent's Keep/Discard decision is the approval surface and the child's
  headless OMP approval mode cannot widen Linewise;
- the child receives no terminal, fetch, browser, memory, rename, notebook, or
  other mutation approval route;
- outside-workspace file consent, web fetch consent, browser consent, and
  session grants remain separate and bound to the parent owner/session; a
  browser-session grant never propagates to a child.

Parent-reviewed child `write` and `edit` are the only mutation routes. Every
other write-capable child request refuses rather than blocking forever, so the
child's headless OMP approval mode still cannot widen Linewise.

## Stop, abort, and revival

Upstream distinguishes a caller signal, user interrupt, wall-clock timeout,
soft request budget, explicit kill, manager shutdown, and later revival. The
parent `task` call may be blocking or asynchronous; `proc://<id>` and Agent Hub
actions can target a descendant.

Linewise has one `AbortController`, one ACP request lifecycle, and one owned
OMP process. `finish()` retires the single `HostTools` scope and retires the
child registry, marking any child still running as `stopped`. A blocking child
ends with the parent turn; there is no per-descendant kill, child tombstone, or
revival. Per-child Stop needs an upstream ACP child-abort route; the extension
API can abort only the current session. The enabled slice does not claim async
background children.

## Review ownership and merge policy

Upstream isolated runs can capture patches or branches and merge them into the
parent checkout. Linewise's journal attributes every write to one active
session `owner` ([`src/host-tools.ts`](../src/host-tools.ts)). Child `write` and
`edit` operations carry `provenance.child.sessionId` while remaining in the
parent owner's pending review, so the parent accepts or rejects them without a
separate child review. `move` and `delete` stay blocked for children.
A child's isolated Git branch is not a Linewise review owner.

## Output, UI, and aggregation

Upstream returns a typed `SingleResult` with identity, status, duration,
tokens, model/route, structured output, artifacts, and bounded output; batch
calls also stream progress. Child progress is not a parent ACP transcript.

Source inspection of OMP 19.9.0 shows ACP subscribes only to the parent
`AgentSession`; child output is not forwarded as `session/update`. At the end of
a parent turn ACP emits a parent `usage_update` whose cost includes the
subagent tree. That is aggregate cost, not a child transcript, child context
window, child review, or child control surface. Linewise displays the parent
transcript, parent footer, a bounded runtime-reported child summary, and a
bounded guard-recorded roster/transcript (eight children, 32 events each, 4000
characters per event). Roster status is updated from the shared
`task:subagent:lifecycle` channel (`completed`, `failed`, `aborted` → stopped)
and merged by the runtime task id; the roster is not a full child ACP
transcript.

## Concurrency, cost, privacy, and retention

Upstream has a session-scoped concurrency bound, recursion limits, per-child
model/effort selection, soft budgets, output caps, and artifact retention. Those
are upstream defaults/settings, not Linewise limits. Linewise must not quote a
default concurrency/depth number as a local guarantee.

Decision for this enabled slice: Linewise does not enforce local child
concurrency, recursion, queue, cost, or output caps. It defers explicitly to
OMP's session-scoped settings and does not publish an upstream number as a
Linewise guarantee. The only local bound is the eight-task `task` request shape
in `delegationRequest`; it is enforced before the guard permits the tool call
and is not a runtime, queue, or cost cap. A local cost budget waits for usable
per-child attribution.

The parent `task` result appends a bounded summary from OMP's
`TaskToolDetails` results: child id, agent, status, tokens, latest context
window, and input/output usage when reported. Missing fields are hidden rather
than zeroed; aggregate parent usage is not copied into per-child lines. The
guard also writes a bounded diagnostic `children.jsonl` line under the artifact
root and appends a bounded child roster/transcript to the parent turn. The turn
roster is retained with that turn, capped at eight children and 32 events per
child; the diagnostic file is capped at 512 KiB with only a trailing line window
retained, and its controller directory is removed when that controller slot is
retired or its session is deleted. It is not a separate child record or export
policy.

The summary is part of the parent task result, so it inherits that conversation's
storage, retention, export, and deletion rules; no separate child record or
artifact is written. It is appended once from the settled result, so rerender or
resume does not double count. Parent Stop owns the child tree; the native fixture
starts two delayed children and verifies both abort, while foreign child updates
remain ignored by the parent turn. A child still running when the parent scope
retires is recorded as `stopped`; a late lifecycle or transcript event cannot
update the retired turn.

For Linewise, write-capable delegation would need explicit answers for:

- maximum children and queued jobs, with deterministic Stop cleanup;
- per-child cost/token/context/route reporting and whether it is attributed to
  the parent footer or hidden;
- child access to terminals, web, browser pages, and credentials;
- child transcript/artifact storage, privacy, retention, export, and deletion;
- child model requests and auxiliary inference under the same no-silent-cost
  rules as the parent.

## Verified upstream facts

"Verified" here means checked in the pinned `v19.9.0` source/docs or in the
synthetic/native Linewise fixtures. It does not mean a real-model subagent ran;
runtime behavior still needs an explicit enabled profile and an authorized
real-inference acceptance before any claim beyond this contract.

| Fact                                                                                                      | Evidence                                                                                                                   | Status                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native `task` batch/flat schema fields                                                                    | `packages/coding-agent/src/task/types.ts`                                                                                  | Verified from pinned source                                                                                                                                   |
| Restricted children rebind parent extension factories; tools cannot widen the restricted set              | `docs/extension-loading.md`                                                                                                | Verified from pinned docs                                                                                                                                     |
| Child tool authority starts from explicit `agent.tools` when present; restricted sessions are not widened | `packages/coding-agent/src/task/executor.ts`                                                                               | Verified from pinned source; exact default tool set not runtime-exercised                                                                                     |
| Child extension factories are initialized in the child session                                            | `task/executor.ts` `initializeExtensions(session, ...)`; [`scripts/delegation-child.mjs`](../scripts/delegation-child.mjs) | Verified by the native child fixture with a fake provider and no network                                                                                      |
| Child plugin/tool calls reach the Linewise guard                                                          | Rebinding path plus `src/omp-guard.ts`; guard context exposes `agent.kind === "sub"`                                       | Verified by the native child fixture: `read`/`grep`/`glob`/`write` execute; outside-root/private reads refuse; write reaches the ACP host; parent Stop aborts |
| Child updates reach ACP                                                                                   | ACP subscribes to the parent session; no child subscription was found; end-of-turn `usage_update` includes tree cost       | Source-inspected; **unverified at runtime**                                                                                                                   |
| Child usage/status result data                                                                            | `TaskToolDetails.results` via the guard `tool_result` hook; [`src/child-summary.ts`](../src/child-summary.ts)              | Verified by the native child fixture and the real-model delegation live case's reported child usage                                                           |
| Child edits merge into Linewise review                                                                    | `MutationOrigin` in `src/mutations.ts`; child provenance in `src/host-tools.ts`; native-edit unit test                     | Verified by unit tests and the real-model delegation live case: child edit enters parent review and Discard restores the file                                 |

The upstream schema and extension docs are re-pinned to `v19.9.0`; older local
contract checkouts are not authoritative.

## Remaining enablement prerequisites

The enabled slice is available. Later tool-parity work still needs:

1. A parent-owned child registry with live status and exact per-child Stop,
   terminal, browser, and process cleanup. The registry, bounded roster,
   lifecycle status, and parent-Stop retirement are enabled; exact per-child
   Stop still needs an upstream ACP child-abort route.
2. Child approval attenuation for terminal/web/browser routes that never
   silently inherits `Allow All`/`YOLO`, file/browser/fetch grants, or parent
   credentials.
3. A review ownership policy for child deletes/moves/renames and isolated Git
   branches; those routes remain blocked.
4. Enforced concurrency, recursion, cost, and output caps in this checkout,
   published as Linewise limits rather than upstream defaults.
5. An authorized real-inference acceptance run for the enabled profile. The
   deterministic native child fixture covers guard loading, tool scope,
   outside-root/private refusal, child write, two-child Stop, and
   runtime-reported child result fields. Foreign child update rejection is
   covered by the session-presentation tests.

The enabled contract is covered by
[`src/test/delegation.test.ts`](../src/test/delegation.test.ts),
[`src/test/omp-guard.test.ts`](../src/test/omp-guard.test.ts),
[`src/test/file-policy.test.ts`](../src/test/file-policy.test.ts),
[`src/test/host-tools.test.ts`](../src/test/host-tools.test.ts),
[`src/test/acp.test.ts`](../src/test/acp.test.ts),
[`src/test/child-summary.test.ts`](../src/test/child-summary.test.ts), and
[`src/test/session-presentation.test.ts`](../src/test/session-presentation.test.ts):
no workspace-task delegation shapes, no outside-root child reads, no internal
URI reads, no foreign session authority, no late child writes or terminals, and
no parent mutation from a foreign notification.

The native child fixture is
[`scripts/delegation-child.mjs`](../scripts/delegation-child.mjs) with
[`scripts/delegation-fixture.mjs`](../scripts/delegation-fixture.mjs). It runs
`scripts/delegation-child.mjs` and `scripts/delegation-child.mjs --stop` in the
`native` quality suite.
