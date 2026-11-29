# Delegated OMP Subagents

Status: **delegation is not enabled**. Linewise exposes exactly the 16 tools in
[docs/tools.md](tools.md); there is no `subagent`, `agent`, `delegate`, Agent
Hub, child roster, or child transcript. The active `task` tool is the strict
VS Code workspace-task runner, not OMP's native delegation tool.

This document is the ownership contract for the current fail-closed slice and
the prerequisites for a later enablement decision. It does not claim delegated
agents work, and it does not treat an upstream setting such as
`async.enabled: false` or `launch.enabled: false` as a security boundary.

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

Linewise registers a different `task` with this strict schema
([`src/task-policy.ts`](../src/task-policy.ts)):

```ts
{
  name: string,
  source: string,
  timeout?: 1..120 | null,
  graph?: [{ id, name, source, dependsOn[], readiness? }] // 1..4
}
```

Delegation-shaped calls therefore fail as workspace-task validation errors
before any permit, native task, approval, or process exists. The same reasoning
applies to collision-prone aliases: adding `subagent`, `agent`, or `delegate`
would need a separate reviewed decision and a real ownership implementation.

## Current fail-closed boundary

| Surface                                | Current behavior                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delegation-shaped `task`               | Rejected by the strict workspace-task schema and by the pre-execution guard; no permit, VS Code task, approval, or child is created.                                          |
| Internal URI reads                     | `read` rejects `agent://`, `history://`, `proc://`, `omp://`, `xd://`, and `file://` before filesystem resolution. `fetch` is a separate HTTP(S) tool, not a file/URI bridge. |
| File writes                            | `write` rejects scheme, selector, wrapper, and traversal targets before journal staging.                                                                                      |
| Host file/terminal/permission requests | `HostTools` requires the active ACP session ID for read, write, permission, terminal create/output/wait/kill/release, and rejects a foreign `child` ID.                       |
| Late requests                          | The same host checks reject a child request after the parent prompt's `finish()`; nothing can write or launch a terminal through the retired scope.                           |
| Foreign session updates                | `applyNotification` drops any notification whose `sessionId` is not the connected ACP session, so it cannot alter the parent turn, usage, config options, or transcript.      |

These are synthetic checks against the existing extension/ACP/runtime fixtures.
No subagent is spawned and no real model request is made.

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
`executor.ts` starts from an explicit `agent.tools` list when present, adds
`task` only for declared spawns below the depth limit, expands `exec`, and
strips parent-owned `todo`; when no explicit list is supplied the child gets
the session's default enabled set, not a Linewise allowlist.

The parent `--tools` startup list and the guard's `setActiveTools` list are not
per-child policy. A child could inherit tools that have no child ownership
mapping. In particular, the mutation broker is keyed by one artifact directory
and one active-prompt scope, not by child ID. A child request entering that
directory during a parent prompt could otherwise be served under the parent
scope. Do not enable delegation until the guard and every host-mediated
mutation carry an unforgeable parent/child identity and the broker namespaces
or rejects child requests.

## Approval attenuation

OMP forces `tools.approvalMode: "yolo"` for ordinary headless subagents so they
can run without a UI ([`executor.ts`](https://github.com/can1357/oh-my-pi/blob/v19.2.1/packages/coding-agent/src/task/executor.ts)).
Upstream states that user `tools.approval` policies still apply, but a child is
not in front of the Linewise approval surface.

Linewise's `rules` / `ask` / `Allow All` / `YOLO` setting is a command
permission mode, not a general child-authority grant. In particular:

- `Allow All` and `YOLO` apply to commands in the current host prompt;
- outside-workspace file consent, web fetch consent, browser consent, and
  session grants remain separate and are bound to the parent owner/session;
- a child must never inherit a broad parent mode as an automatic grant, and a
  headless child must fail closed when it cannot reach a host decision.

An enablement implementation needs explicit attenuation rules: which tools a
child may request, which consent is parent-visible, and which requests always
refuse rather than blocking forever.

## Stop, abort, and revival

Upstream distinguishes a caller signal, user interrupt, wall-clock timeout,
soft request budget, explicit kill, manager shutdown, and later revival. The
parent `task` call may be blocking or asynchronous; `proc://<id>` and Agent Hub
actions can target a descendant.

Linewise has one `AbortController`, one ACP request lifecycle, and one owned
OMP process. `finish()` retires the single `HostTools` scope. There is no
per-descendant kill, no child-specific tombstone, and no revival. Enabling
delegation requires deciding whether Stop kills every descendant, only the
parent turn, or leaves an idle child alive, and proving the choice against the
host/process/browser/terminal owners.

## Review ownership and merge policy

Upstream isolated runs can capture patches or branches and merge them into the
parent checkout. Linewise's journal attributes every write to one active
session `owner` ([`src/host-tools.ts`](../src/host-tools.ts)) and has no child
provenance, per-child pending review, or child-to-parent merge operation.
Accepting a child edit into the parent journal without that identity would make
Keep/Undo claims about the wrong author and could mix two prompts' changes.

The only acceptable future policy is explicit: child edits are either not
allowed, retained as a separate child review owned by that child, or merged
after a parent-visible decision with exact provenance. A child's isolated Git
branch is not a Linewise review owner.

## Output, UI, and aggregation

Upstream returns a typed `SingleResult` with identity, status, duration,
tokens, model/route, structured output, artifacts, and bounded output; batch
calls also stream progress. Child progress is not a parent ACP transcript.

Source inspection of OMP 19.2.1 shows ACP subscribes only to the parent
`AgentSession`; child output is not forwarded as `session/update`. At the end of
a parent turn ACP emits a parent `usage_update` whose cost includes the
subagent tree. That is aggregate cost, not a child transcript, child context
window, child review, or child control surface. Linewise currently displays
only the parent transcript and parent usage/footer.

## Concurrency, cost, privacy, and retention

Upstream has a session-scoped concurrency bound, recursion limits, per-child
model/effort selection, soft budgets, output caps, and artifact retention. Those
are upstream defaults/settings, not Linewise limits. Linewise must not quote a
default concurrency/depth number as a local guarantee.

For Linewise, enabling delegation would need explicit answers for:

- maximum children and queued jobs, with deterministic Stop cleanup;
- per-child cost/token/context/route reporting and whether it is attributed to
  the parent footer or hidden;
- child access to workspace files, outside-workspace roots, terminals, web,
  browser pages, and credentials;
- child transcript/artifact storage, privacy, retention, export, and deletion;
- child model requests and auxiliary inference under the same no-silent-cost
  rules as the parent.

## Verified upstream facts

"Verified" here means checked in the pinned `v19.2.1` source/docs or in the
existing synthetic Linewise fixture. It does not mean a native subagent was
run. Runtime behavior still needs an explicit enabled profile and real
acceptance before any claim beyond this contract.

| Fact                                                                                                      | Evidence                                                                                                             | Status                                                                                                                       |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Native `task` batch/flat schema fields                                                                    | `packages/coding-agent/src/task/types.ts`                                                                            | Verified from pinned source                                                                                                  |
| Restricted children rebind parent extension factories; tools cannot widen the restricted set              | `docs/extension-loading.md`                                                                                          | Verified from pinned docs                                                                                                    |
| Child tool authority starts from explicit `agent.tools` when present; restricted sessions are not widened | `packages/coding-agent/src/task/executor.ts`                                                                         | Verified from pinned source; exact default tool set not runtime-exercised                                                    |
| Child extension factories are initialized in the child session                                            | `task/executor.ts` `initializeExtensions(session, ...)`                                                              | Source-inspected; no Linewise child runtime fixture                                                                          |
| Child plugin/tool calls reach the Linewise guard                                                          | Same rebinding path plus `src/omp-guard.ts`                                                                          | **Unverified at runtime**; the guard `tool_call` event has no session/agent identity, so child authority is not yet provable |
| Child updates reach ACP                                                                                   | ACP subscribes to the parent session; no child subscription was found; end-of-turn `usage_update` includes tree cost | Source-inspected; **unverified at runtime**                                                                                  |
| Child edits merge into Linewise review                                                                    | No child provenance or merge path exists                                                                             | Not supported                                                                                                                |

The upstream schema and extension docs are re-pinned to `v19.2.1`; older local
contract checkouts are not authoritative.

## Enablement prerequisites

Delegation must remain disabled until a separate approved implementation
provides at least:

1. A child identity carried by the guard and every mutation, not inferred from
   a shared directory or a process-global guard variable.
2. A parent-owned child registry with exact Stop, terminal, browser, and
   process cleanup.
3. Child approval attenuation that never silently inherits `Allow All`/`YOLO`,
   file/browser/fetch grants, or parent credentials.
4. A review ownership policy with per-child provenance and an explicit merge
   decision; no child edit may be attributed to the parent by default.
5. Child output/transcript/usage storage and UI aggregation, including honest
   unknown/stale fields and retention/deletion.
6. Enforced concurrency, recursion, cost, and output caps in this checkout,
   published as Linewise limits rather than upstream defaults.
7. A synthetic child fixture proving guard loading, tool scope, foreign ACP
   rejection, Stop fan-out, and no model request, followed by a separately
   authorized native acceptance run.

Until then, the fail-closed tests in
[`src/test/delegation.test.ts`](../src/test/delegation.test.ts),
[`src/test/file-policy.test.ts`](../src/test/file-policy.test.ts),
[`src/test/host-tools.test.ts`](../src/test/host-tools.test.ts),
[`src/test/acp.test.ts`](../src/test/acp.test.ts), and
[`src/test/session-presentation.test.ts`](../src/test/session-presentation.test.ts)
are the contract: no delegation aliases, no internal URI reads, no foreign
session authority, no late child writes or terminals, and no parent mutation
from a foreign notification.
