# Archive And Storage Implementation Plan

Status: implemented. The archive spill, state-budget eviction, pinned protection, payload offload,
total-footprint queue, settings and UI below are in the working tree. [TODO.md](../TODO.md) remains
the task ledger; this plan does not create or claim an issue.

The approved UI is the sidebar mock in `reports/ux-mock/archive-inline/`: one always-visible archive
group under the last active session, a chevron, and one-line archived rows with hover-revealed
discard/pin/trash actions. The earlier storage-editor, footer summary, pressure banner, post-eviction
toast, and cleanup-settings screens are superseded and are not part of this plan.

## Target Behavior

- Archiving is a bounded, short-lived holding queue. The oldest unpinned archived session is the first
  thing sacrificed when storage is tight.
- The user is never blocked by a storage error while an unpinned archived session exists.
- Two budgets are enforced independently:
  - state index: `state.json`, 128 MiB default (`omp.storage.maximumStateMiB`, range 32–1024); pressure is resolved losslessly by paging payload to disk;
  - total footprint: `state.json` + transcripts + attachment artifacts + native OMP session files,
    256 MiB; pressure removes the oldest unpinned archived session.
- Archived sessions default to removal after 7 days. `Keep` pins a session out of both TTL and
  capacity eviction.
- Active, connected, running, pending-review, history-recovery, and recovery-archive sessions are
  never automatically removed.
- The UI uses the existing session-manager markup and codicons. No new status chips, no storage
  manager, no modal, no toast.

## Invariants

1. An archived session never serializes turn payloads into `state.json`.
2. `state.json` is an index. Full turns live in `transcripts/`; shared images and review bodies live in
   the content-addressed artifact store.
3. A failed state write leaves the previous `state.json`, the full transcript, and the review journal
   intact.
4. Automatic deletion only considers archived, unpinned sessions that are not otherwise protected.
5. Manual restore reproduces the complete transcript, including turns older than the state window.
6. Budget enforcement is part of the queued write path; it cannot race a second persist.
7. No automatic deletion happens on the first activation after upgrade without a grace window.

## Policy And Schema

Extend `src/storage-policy.ts`:

| Constant                  | Value           | Meaning                                           |
| ------------------------- | --------------- | ------------------------------------------------- |
| `maximumStateBytes`       | 128 MiB default | State index cap (`omp.storage.maximumStateMiB`)   |
| `maximumStorageBytes`     | 256 MiB         | New total on-disk cap                             |
| `stateSoftWatermark`      | 0.90            | Start spilling live turns above this              |
| `stateEvictionTarget`     | 0.80            | Stop index eviction once below this               |
| `totalEvictionTarget`     | 0.90            | Floor after a total-budget eviction               |
| `archivedRetentionDays`   | 7               | Default archive TTL; `0` disables automatic TTL   |
| `archivePolicyGraceMs`    | 24 h            | No TTL/capacity deletion during the first upgrade |
| `maximumStorageScanFiles` | 4096            | Bound for transcript/artifact/native scans        |

Extend `SavedSession` in `src/state.ts`:

- `pinnedAt?: number` — user pressed Keep.
- `archivedAt` continues to be the queue timestamp.
- `transcript` keeps `{ file, turns, bytes }`.
- `state.archivePolicyStartedAt?: number` — set on first load when absent. TTL is measured from
  `max(archivedAt, archivePolicyStartedAt)`, so pre-existing archives get a full grace period.
- No state schema version bump. The fields are optional and older builds ignore them.

Replace the `user-archive` protection with `pinned`:

- Move the protection computation out of `src/storage.ts` into a shared module (for example
  `src/session-protection.ts`) so both `StateStore` and storage maintenance use one definition.
- `StateStore` needs the live/connected session ids to compute protection. Add a
  `liveSessions: () => readonly string[]` callback to the constructor, defaulting to `() => []` for
  existing tests.
- `src/storage.ts` keeps display/inventory logic; `planSessionRemoval` now permits archived sessions
  but refuses pinned ones.
- `src/retention.ts` candidates include archived sessions, ordered by `archivedAt`, and exclude
  pinned/protected sessions.

## Phase 1: Archive Spill And Restore

Goal: archiving actually frees index space, with zero data loss.

Changes in `src/state.ts`:

- In `persistedSessions()`:
  - if `saved.archivedAt !== undefined`, always write a transcript for the full in-memory turns
    (even when the count is ≤ `recentTurns`), set/keep `saved.transcript`, update
    `transcriptSignatures`, then serialize `turns: []`;
  - drop the in-memory turns only after the transcript write succeeds;
  - delete a transcript only for a restored, hydrated session whose turns now fit the state window.
- `hydrate()` already handles archived sessions; make restore call it before clearing `archivedAt`.
- `editSession()` remains the state mutation. The actual transcript write belongs to persist so the
  state pointer and transcript are committed in the same queued action.

Changes in `src/host-view.ts` / `src/sessions.ts`:

- `restoreSession`: `await store.hydrate(saved)` before clearing `archivedAt`.
- `openSession`/`inspectSession` already hydrate; verify archived open paths do.
- `resumeSession` continues to refuse an archived session until restored.

Acceptance:

- Archiving a session with ≤ 32 turns writes `transcripts/<hash>.json`.
- Archived sessions serialize `turns: []`; the full turn count survives in `turnCount` and the
  transcript pointer.
- Restore returns the exact full transcript; repeated persist does not rewrite an unchanged
  transcript.
- A failed state write leaves the prior state and the new transcript (the transcript is an orphan,
  removed by the existing cleanup path).

Tests: `src/test/state.test.ts`, `src/test/sessions.test.ts`, plus a storage-fault case that fails the
state rename after a transcript write.

## Phase 2: State Index Enforcement

Goal: index pressure self-heals without user action.

Rework `StateStore.persist()` in `src/state.ts`:

1. Build the normal snapshot (archived sessions spilled by Phase 1).
2. If bytes exceed 90% of `maximumStateBytes`, spill older turns from the oldest unprotected live
   sessions until below the soft watermark. Spill is lossless: write the full transcript, keep a
   bounded recent window, and retain the transcript pointer. The spill ladder is 16, 8, 4, 2, 1,
   0 turns; a hydrated protected session can therefore always reduce to index metadata while its
   full history stays restorable from the transcript.
3. If bytes still exceed `maximumStateBytes`, force the remaining review text into payload
   artifacts before any session eviction. If still over budget, remove the archived queue head:
   `archivedAt` ascending, then `lastActivityAt`, excluding pinned/protected sessions. Rebuild the
   snapshot until at or below the 80% target.
4. If no eligible session remains, throw a specific error naming protected sessions and giving
   review/workflow/setting recovery guidance. An already-over-budget persisted state may commit
   progressively smaller snapshots; normal states never commit growth above budget after a
   rejected write.
5. Write transcript versions under immutable content-hash filenames, commit the state rename first,
   then unlink obsolete transcripts, evicted references, and unpruned payloads. A failed commit
   removes only newly written transcript/payload files and leaves committed files untouched.

Rollback:

- Snapshot all top-level state fields and per-session transcript metadata before mutation; restore
  them, along with transcript signatures and spill windows, on a failed write.
- Never overwrite a transcript referenced by committed state before the state rename succeeds.
- Do not unlink anything until the state rename succeeds.
- Failed `updateSessions()` calls restore `changes`, `sessions`, and `activeSessionId` together.

Eviction order and protection must be a shared, testable function. Do not duplicate the protection
rules in state and retention code.

Tests:

- Eviction order is strictly `archivedAt` then `lastActivityAt`.
- Pinned, active, connected, running, pending-review, history-recovery, and recovery-archive sessions
  are never evicted.
- Eviction stops at 80% so consecutive writes do not evict one session each.
- The error is only reachable when every archived session is pinned or protected.
- The reported 63.8 MiB state with eight archived sessions drops to approximately live-session size
  after one persist and remains restorable.

## Phase 3: Total Footprint, TTL, And Keep

Goal: disk pressure removes the oldest archived session; the 7-day queue drains itself.

Add a bounded footprint scan to `src/storage-files.ts`:

- `scanStoragePayloads(store)` walks `transcripts/` and `attachments/`, rejecting symlinks and
  non-regular files, and returns sizes plus counts within `maximumStorageScanFiles`.
- Reuse `scanArtifacts()` for `omp-sessions/`.
- Total = persisted `state.json` bytes + transcript bytes + attachment bytes + native artifact bytes.

Trigger points (no recurring timer):

- after `StateStore.load()` in `initializeStorage()`;
- after archive/restore/remove and after a manual Keep change;
- when a state write crosses the soft watermark or when the last known total was above 80%;
- on activation.

`StorageMaintenance.reconcile()`:

1. If `archivePolicyStartedAt` is new, defer automatic deletion for `archivePolicyGraceMs`.
2. Remove unpinned archived sessions whose effective age is at least `archivedRetentionDays`.
3. If total > `maximumStorageBytes`, remove the oldest unpinned archived sessions until at or below
   `totalEvictionTarget`.
4. Persist the removals as one state update, then unlink transcripts/native artifacts. Failures leave
   orphans; they do not resurrect a deleted row.
5. Never remove protected sessions.

Add `pinnedAt` toggling:

- `keepSession` sets `pinnedAt = Date.now()`; `unkeepSession` deletes it.
- Pin changes persist immediately through the existing session update path.
- A pinned archived session is excluded from TTL, total eviction, and retention candidates, but can
  still be restored or manually removed.

Settings (native VS Code, no custom UI):

- `omp.storage.archivedRetentionDays` default 7, range 0–90.
- `omp.storage.maximumTotalMiB` default 256, range 128–1024.
- `omp.storage.autoEvictArchived` default true.
- `omp.storage.maximumStateMiB` default 128, range 32–1024.
- `initializeStorage()` reads these and passes the state and total budgets to `StateStore` / `StorageMaintenance`; the effective state budget is capped by `maximumTotalMiB`, and changes apply on next extension activation.

Tests:

- TTL uses `max(archivedAt, archivePolicyStartedAt)`.
- Pin prevents TTL and capacity eviction.
- Total budget removal order matches `archivedAt`.
- A missing transcript does not block row removal; the orphan scan does not fail the reconcile.
- Scan refuses symlinks and stops at the file-count budget.

## Phase 4: Inline Archive UI

The approved interaction is the inline mock. Use the existing `media/sessions.js` and
`media/sessions.css`; do not add a separate storage editor.

`media/sessions.js`:

- Remove the `Show archived` filter checkbox and the conditional archived group.
- Keep an always-present archive group when `archiveBytes > 0`:
  - header text: `Archive (52.3 / 256 MB)`, same `session-group` header weight and margins;
  - `color` on the usage note only: default `--vscode-descriptionForeground`, amber at 80%,
    red at 100%;
  - a 20px `icon-button` chevron (`codicon-chevron-right` / `codicon-chevron-down`) with
    `aria-expanded`;
  - `archiveOpen` replaces `showArchived` in local display state; it defaults to closed and is not
    persisted.
- Archived rows reuse `session-row`, `session-open`, `session-row-text`, and `session-row-actions`:
  - one-line compact text: `Name` plus `(4.2 MB)`;
  - actions revealed on hover/focus, exactly like existing session rows:
    `discard` (Restore), `pin` (Keep/Kept), `trash` (Remove);
  - no grey backdrop behind the action cluster for archive rows;
  - action buttons inherit the normal session text color.
- Active session rows are unchanged: green connected dot, existing pending-review `files` icon, no
  chips.
- Remove uses a two-step inline confirm: the first click changes the trash button to a red confirm
  state, and the second click removes. No modal and no separate surface.

`src/state.ts` (webview schema) and `src/host-view.ts`:

- Add `keepSession` (or `pinSession`) and `removeSession` message variants; validate ids and require
  the session to be archived for removal.
- Add to `sessionPresentation()`:
  - `archive: { bytes, budgetBytes }` for the header;
  - per-session `archiveBytes` (transcript bytes) and `pinned`.
- `manageSession()`:
  - `keepSession`: toggle `pinnedAt`, persist, publish;
  - `removeSession`: refuse if protected/live, remove the row and its transcript/native artifacts,
    persist, publish.
- `sessionList()` in `src/sessions.ts` gains `pinned` and `archiveBytes`; no new status fields.

Accessibility:

- The chevron is a real button with `aria-expanded` and a label that changes Show/Hide.
- Archive rows retain keyboard focus and actions are reachable with Tab.
- The usage note is text, not color-only; the color is an enhancement.

Tests: `src/test/webview-sessions.test.ts` for rendering/toggle/actions, plus host tests for
keep/remove authorization and stale ids.

## Phase 5: Payload Offload (Index Completion)

Implemented. `state.json` remains an index even when protected sessions or review items carry
multi-megabyte payloads:

- Inline block images (`block.image`) whose decoded bytes exceed 32 KiB persist as content-addressed
  image references in `state-payloads/`; state keeps `{ mimeType, artifact }` and `StateStore.load()`
  inflates the runtime payload back to `{ mimeType, data }`.
- Review change strings (`before`, `after`, `applied`, `suggestion`, `intermediate`,
  `destination.after`, and `hunkIntent.before/after`) above 32 KiB persist as chunked content-addressed
  text references (chunks at most 2 MiB UTF-8). Load inflates them back to strings so review code and
  exports keep their existing synchronous value types.
- `state-payloads/` is separate from context `attachments/`, counted in the storage footprint, and
  pruned after every successful commit against the payload references in the newly written state.
- Existing inline state remains readable; the first successful save migrates large payloads to
  artifacts without changing the in-memory objects.

Acceptance:

- A session with many screenshots keeps `state.json` under the soft watermark regardless of image
  count.
- Restoring a review hunk or opening a screenshot resolves the same bytes.
- Orphaned payload artifacts disappear after the next successful state commit; failed commits leave
  the previous state and its references intact.

## Migration And Rollback

- No state version bump. `pinnedAt` and `archivePolicyStartedAt` are optional.
- First activation after upgrade:
  - set `archivePolicyStartedAt`;
  - spill archived sessions on the first persist;
  - do not TTL-delete or capacity-delete pre-existing sessions during the grace window.
- Existing inline state remains readable. Large payloads move into `state-payloads/` refs on the
  first successful save; missing or corrupt payload artifacts refuse load without overwriting the
  existing state or review snapshots.
- Existing transcripts remain valid. New transcripts use the existing `transcripts/<32 hex>.json`
  naming and `{ file, turns, bytes }` pointer.
- Downgrade caveat: an older build does not understand that archived `turns: []` is intentional or
  the payload artifact references. It refuses the state non-destructively; transcript and native
  files are not deleted. Document this in the release notes rather than adding a migration shim.

## Test Matrix

| Area             | Coverage                                                                          |
| ---------------- | --------------------------------------------------------------------------------- |
| Archive spill    | ≤32 and >32 turns, unchanged repeat persist, failed state write, restore          |
| State budget     | live spill, eviction order, protection, 80% hysteresis, final blocking error      |
| Total budget     | footprint categories, TTL, pin, grace window, symlink/file-count refusal          |
| Removal          | archived allowed, pinned refused, live/review/recovery protected, orphan cleanup  |
| UI               | header usage/color, chevron expansion, compact rows, hover actions, keyboard path |
| Webview messages | keep/remove validation, stale ids, owner/running refusal                          |
| Compatibility    | old state with archived turns, pointer-only state, missing transcript             |
| Native           | one archive → restore → keep → remove flow in the pinned workbench                |

Run the focused suites first, then `npm run check`, then the native archive flow. Do not add a test
that only asserts new source text or a bare throw.

## Delivery Slices

Each slice is independently reviewable and shippable:

1. **Spill/restore** (Phase 1): fixes the reported index bloat with no deletion and no behavior change
   outside archived sessions.
2. **State budget and protection** (Phase 2): shared protection rules, pinned sessions, lossless live
   spill, archived eviction, and the final protected-only error.
3. **Total budget and TTL** (Phase 3): bounded footprint scan, 7-day queue, Keep persistence, and the
   three native settings.
4. **Inline UI** (Phase 4): archive group, chevron, compact rows, keep/remove messages, accessibility.
5. **Payload offload** (Phase 5): image and review-body artifacts, independent of the inline UI.

## Risks And Decisions

- **Scan cost:** total footprint scans must be triggered, bounded, and cached; do not run them on every
  keystroke or turn chunk.
- **Live protection injection:** `StateStore` currently has no live-session view. Add one callback and
  keep the default empty for tests; do not duplicate the rules.
- **Destructive Remove:** implemented as the two-step inline confirm above; a single click never
  deletes a transcript.
- **Recently removed:** the approved inline surface has no restore-removed list. This plan retains
  transcripts until the existing orphan cleanup, so data is not immediately destroyed. A visible undo
  group is deferred until requested.
- **Settings:** adding native configuration keys is cheap but expands the supported surface. If the
  team wants zero new settings, ship the constants above and add settings later.
- **Payload offload:** implemented through private `state-payloads/` artifacts for review bodies and
  block images with integrity-checked content-addressed artifacts and cumulative per-change
  offload. The 128 MiB default index cap now covers metadata and protection bookkeeping, not inline
  payloads. Missing or corrupt artifacts refuse load without overwriting state. Older builds
  cannot parse the artifact references and refuse non-destructively.

## Definition Of Done

- The reproduced 63.8 MiB workspace drops to approximately live-session size after one persist, with
  every archived session restorable.
- No storage error is shown while an unpinned archived session remains.
- Total storage above 256 MiB removes only the oldest unpinned archived sessions; `Keep` survives.
- Archived sessions older than 7 days are removed only after the upgrade grace window.
- The sidebar matches the approved inline mock: group-weight header, colored usage note, chevron,
  compact rows, hover-revealed discard/pin/trash icons.
- Focused storage/session/webview tests, `npm run check`, and the native archive/restore flow pass.

## Out Of Scope

- A storage manager/editor, pressure banners, post-eviction toasts, cleanup suggestions, and selection
  checkboxes.
- Changing the native 32 MiB OMP session budget.
- Cross-process state locking.
- Encrypted storage or portable import/export.
- Automatic deletion of live or pinned sessions.
