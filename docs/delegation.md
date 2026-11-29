# Delegated OMP Subagents

Status: **read-only delegation is enabled**. Linewise exposes the 17 tools in
[docs/tools.md](tools.md), including native `task` and the renamed VS Code
`workspace_task`. A child may use only `read`, `grep`, and `glob` inside its
workspace. Child writes, edits, shells, terminals, fetch, browser, ask, task,
rename, code actions, notebook edits, todo, and memory tools are refused before
execution. There is still no child roster, child transcript, per-child Stop, or
write review provenance.

This document is the ownership contract for the current read-only slice and the
remaining enablement prerequisites. It does not treat an upstream setting such
as `async.enabled: false` or `launch.enabled: false` as a security boundary.

## Pinned OMP surface

The reference is OMP **19.2.1** (ACP v1), matching the installed
`omp/19.2.1` binary and the upstream tag
[`v19.2.1`](https://github.com/can1357/oh-my-pi/tree/v19.2.1).

Upstream's native `task` tool has two wire shapes
([`task/types.ts`](https://github.com/can1357/oh-my-pi/blob/v19.2.1/packages/coding-agent/src/task/types.ts)):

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
batch or flat shape but limits `tools` to `read`, `grep`, and `glob`. The old
collision is removed: delegation-shaped `workspace_task` calls fail as
workspace-task validation errors, and workspace-task-shaped native `task` calls
fail as delegation validation errors.

## Current read-only boundary

| Surface                                | Current behavior                                                                                                                                                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native `task`                          | Accepted for a validating batch/flat shape and started from the active parent prompt without a second dialog because children are read-only.                                                                                                                              |
| Child tools                            | The child guard identifies `context.agent.kind === "sub"` and allows only `read`, `grep`, and `glob`, with paths resolved inside the child workspace. Every mutating, terminal, web, browser, ask, task, rename, code-action, notebook, todo, and memory call is blocked. |
| Internal URI reads                     | `read` rejects `agent://`, `history://`, `proc://`, `omp://`, `xd://`, and `file://` before filesystem resolution. `fetch` is a separate HTTP(S) tool, not a file/URI bridge.                                                                                             |
| File writes                            | `write` rejects scheme, selector, wrapper, and traversal targets before journal staging.                                                                                                                                                                                  |
| Host file/terminal/permission requests | `HostTools` requires the active ACP session ID for read, write, permission, terminal create/output/wait/kill/release, and rejects a foreign `child` ID.                                                                                                                   |
| Late requests                          | The same host checks reject a child request after the parent prompt's `finish()`; nothing can write or launch a terminal through the retired scope.                                                                                                                       |
| Foreign session updates                | `applyNotification` drops any notification whose `sessionId` is not the connected ACP session, so it cannot alter the parent turn, usage, config options, or transcript.                                                                                                  |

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
- a child registry, roster, focus, or transcript;
- an idle/parked child that survives a parent turn;
- a child abort or revival that does not terminate the whole OMP process.

The extension's `session/update` handler also ignores non-parent session IDs.
An incoming child notification has no place to land in `SavedSession`, `Turn`,
or the review journal.

## Tool and file authority

Upstream restricted children get the parent's already-imported extension
factories rebound to the child runtime, but "extension tools cannot widen the
restricted tool set or replace built-ins" ([extension loading, restricted
children](https://github.com/can1357/oh-my-pi/blob/v19.2.1/docs/extension-loading.md#restricted-children-and-revival)).
Linewise now uses that rebinding to identify the child in the guard instead of
letting the child inherit the parent default set:

- `session_start` sets the child active tools to `read`, `grep`, and `glob`.
- `tool_call` sees `context.agent.kind === "sub"` and refuses every tool outside
  that set before execution.
- `read`, `grep`, and `glob` paths are resolved with the same canonical
  workspace/private-artifact checks as the parent; outside-root reads and
  searches are refused instead of prompting.

The child has no Linewise ACP client bridge. Its `read` can therefore fall back
to local disk inside the guard-approved workspace, but a child `write` or `edit`
would otherwise fall back to an unreviewed disk mutation. That is why this slice
does not expose the parent write/edit/terminal surface. The mutation broker is
still keyed by one artifact directory and one active-prompt scope; a child request
must not be served under the parent owner without explicit child provenance.

## Approval attenuation

OMP forces `tools.approvalMode: "yolo"` for ordinary headless subagents so they
can run without a UI ([`executor.ts`](https://github.com/can1357/oh-my-pi/blob/v19.2.1/packages/coding-agent/src/task/executor.ts)).
Upstream states that user `tools.approval` policies still apply, but a child is
not in front of the Linewise approval surface.

Linewise's `rules` / `ask` / `Allow All` / `YOLO` setting is a command
permission mode, not a general child-authority grant. In this slice:

- the parent native `task` call is accepted as a read-only delegation request
  under the active prompt; it does not open a second dialog;
- the child never receives a mutation, terminal, fetch, browser, or memory
  approval route, so its OMP headless approval mode cannot widen Linewise;
- outside-workspace file consent, web fetch consent, browser consent, and
  session grants remain separate and bound to the parent owner/session.

Write-capable child delegation still needs explicit attenuation: which tools a
child may request, which consent is parent-visible, and which requests always
refuse rather than blocking forever.

## Stop, abort, and revival

Upstream distinguishes a caller signal, user interrupt, wall-clock timeout,
soft request budget, explicit kill, manager shutdown, and later revival. The
parent `task` call may be blocking or asynchronous; `proc://<id>` and Agent Hub
actions can target a descendant.

Linewise has one `AbortController`, one ACP request lifecycle, and one owned
OMP process. `finish()` retires the single `HostTools` scope. A blocking child
ends with the parent turn; there is no per-descendant kill, child tombstone, or
revival. The current read-only slice does not claim async background children.

## Review ownership and merge policy

Upstream isolated runs can capture patches or branches and merge them into the
parent checkout. Linewise's journal attributes every write to one active
session `owner` ([`src/host-tools.ts`](../src/host-tools.ts)) and has no child
provenance, per-child pending review, or child-to-parent merge operation.
Accepting a child edit into the parent journal without that identity would make
Keep/Undo claims about the wrong author and could mix two prompts' changes.

This slice therefore blocks every child write/edit. A later policy must choose:
no child edits, a separate child review owned by that child, or a parent-visible
merge with exact provenance. A child's isolated Git branch is not a Linewise
review owner.

## Output, UI, and aggregation

Upstream returns a typed `SingleResult` with identity, status, duration,
tokens, model/route, structured output, artifacts, and bounded output; batch
calls also stream progress. Child progress is not a parent ACP transcript.

Source inspection of OMP 19.2.1 shows ACP subscribes only to the parent
`AgentSession`; child output is not forwarded as `session/update`. At the end of
a parent turn ACP emits a parent `usage_update` whose cost includes the
subagent tree. That is aggregate cost, not a child transcript, child context
window, child review, or child control surface. Linewise displays the parent
transcript, parent footer, and a bounded runtime-reported child summary.

## Concurrency, cost, privacy, and retention

Upstream has a session-scoped concurrency bound, recursion limits, per-child
model/effort selection, soft budgets, output caps, and artifact retention. Those
are upstream defaults/settings, not Linewise limits. Linewise must not quote a
default concurrency/depth number as a local guarantee.

Decision for this read-only slice: Linewise does not enforce local child
concurrency, recursion, queue, cost, or output caps. It defers explicitly to
OMP's session-scoped settings and does not publish an upstream number as a
Linewise guarantee. The only local bound is the eight-task `task` request shape
in `delegationRequest`; it is enforced before the guard permits the tool call
and is not a runtime, queue, or cost cap. A local cost budget waits for usable
per-child attribution.

The parent `task` result appends a bounded summary from OMP's
`TaskToolDetails` results: child id, agent, status, tokens, latest context
window, and input/output usage when reported. Missing fields are hidden rather
than zeroed; aggregate parent usage is not copied into per-child lines. This is
a completion summary, not a live child roster, transcript, review, or Stop
control. End-of-turn parent usage still aggregates the child tree.

The summary is part of the parent task result, so it inherits that conversation's
storage, retention, export, and deletion rules; no separate child record or
artifact is written. It is appended once from the settled result, so rerender or
resume does not double count. Parent Stop owns the child tree; the native fixture
starts two delayed children and verifies both abort, while foreign child updates
remain ignored by the parent turn.

For Linewise, write-capable delegation would need explicit answers for:

- maximum children and queued jobs, with deterministic Stop cleanup;
- per-child cost/token/context/route reporting and whether it is attributed to
  the parent footer or hidden;
- child access to terminals, web, browser pages, and credentials;
- child transcript/artifact storage, privacy, retention, export, and deletion;
- child model requests and auxiliary inference under the same no-silent-cost
  rules as the parent.

## Verified upstream facts

"Verified" here means checked in the pinned `v19.2.1` source/docs or in the
synthetic/native Linewise fixtures. It does not mean a real-model subagent ran;
runtime behavior still needs an explicit enabled profile and an authorized
real-inference acceptance before any claim beyond this contract.

| Fact                                                                                                      | Evidence                                                                                                                   | Status                                                                                                                                   |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Native `task` batch/flat schema fields                                                                    | `packages/coding-agent/src/task/types.ts`                                                                                  | Verified from pinned source                                                                                                              |
| Restricted children rebind parent extension factories; tools cannot widen the restricted set              | `docs/extension-loading.md`                                                                                                | Verified from pinned docs                                                                                                                |
| Child tool authority starts from explicit `agent.tools` when present; restricted sessions are not widened | `packages/coding-agent/src/task/executor.ts`                                                                               | Verified from pinned source; exact default tool set not runtime-exercised                                                                |
| Child extension factories are initialized in the child session                                            | `task/executor.ts` `initializeExtensions(session, ...)`; [`scripts/delegation-child.mjs`](../scripts/delegation-child.mjs) | Verified by the native child fixture with a fake provider and no network                                                                 |
| Child plugin/tool calls reach the Linewise guard                                                          | Rebinding path plus `src/omp-guard.ts`; guard context exposes `agent.kind === "sub"`                                       | Verified by the native child fixture: `read`/`grep`/`glob` execute; outside-root, private, and mutation calls refuse; parent Stop aborts |
| Child updates reach ACP                                                                                   | ACP subscribes to the parent session; no child subscription was found; end-of-turn `usage_update` includes tree cost       | Source-inspected; **unverified at runtime**                                                                                              |
| Child usage/status result data                                                                            | `TaskToolDetails.results` via the guard `tool_result` hook; [`src/child-summary.ts`](../src/child-summary.ts)              | Verified by the native child fixture with a fake provider; no real-model claim                                                           |
| Child edits merge into Linewise review                                                                    | No child provenance or merge path exists; child writes/edit are blocked in this slice                                      | Not supported                                                                                                                            |

The upstream schema and extension docs are re-pinned to `v19.2.1`; older local
contract checkouts are not authoritative.

## Remaining enablement prerequisites

The read-only slice is enabled. Later write/tool-parity work still needs:

1. A child identity carried by every host-mediated mutation, not inferred from
   a shared directory or a process-global guard variable.
2. A parent-owned child registry with live status and exact Stop, terminal,
   browser, and process cleanup for tool parity.
3. Child approval attenuation that never silently inherits `Allow All`/`YOLO`,
   file/browser/fetch grants, or parent credentials.
4. A review ownership policy with per-child provenance and an explicit merge
   decision; no child edit may be attributed to the parent by default.
5. Child live progress/transcript storage and UI; the current result summary is
   bounded and uses runtime-reported fields, with no separate retention.
6. Enforced concurrency, recursion, cost, and output caps in this checkout,
   published as Linewise limits rather than upstream defaults.
7. An authorized real-inference acceptance run for the enabled profile. The
   deterministic native child fixture covers guard loading, tool scope,
   outside-root/private/mutation refusal, two-child Stop, and runtime-reported
   child result fields. Foreign child update rejection is covered by the
   session-presentation tests.

The read-only contract is covered by
[`src/test/delegation.test.ts`](../src/test/delegation.test.ts),
[`src/test/omp-guard.test.ts`](../src/test/omp-guard.test.ts),
[`src/test/file-policy.test.ts`](../src/test/file-policy.test.ts),
[`src/test/host-tools.test.ts`](../src/test/host-tools.test.ts),
[`src/test/acp.test.ts`](../src/test/acp.test.ts),
[`src/test/child-summary.test.ts`](../src/test/child-summary.test.ts), and
[`src/test/session-presentation.test.ts`](../src/test/session-presentation.test.ts):
no workspace-task delegation shapes, no child mutation authority, no outside-root
child reads, no internal URI reads, no foreign session authority, no late child
writes or terminals, and no parent mutation from a foreign notification.

The native child fixture is
[`scripts/delegation-child.mjs`](../scripts/delegation-child.mjs) with
[`scripts/delegation-fixture.mjs`](../scripts/delegation-fixture.mjs). It runs
`scripts/delegation-child.mjs` and `scripts/delegation-child.mjs --stop` in the
`native` quality suite.
