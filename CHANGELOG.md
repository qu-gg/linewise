# Changelog

## 0.4.0

Feature release upgrading Linewise to OMP 19.9.0 with plan mode, single-value ACP elicitations, retry/note/tool-metadata protocol support, and approval hardening, plus OpenRouter endpoint selection. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.9.0; Remote-SSH remains unvalidated.

### Included PRs

- [#243](https://github.com/qu-gg/linewise/pull/243) — feat(route): list every OpenRouter endpoint with public throughput
- [#244](https://github.com/qu-gg/linewise/pull/244) — Upgrade to OMP 19.9.0
- [#245](https://github.com/qu-gg/linewise/pull/245) — Add OMP 19.9 protocol features and approval hardening

### Changes

- Target OMP 19.9.0 and `@oh-my-pi/pi-natives` 19.9.0. Keep OMP-facing startup files alive for native fork/load, await the asynchronous Mnemopi inspection API, and pin delegated children to a blocking Linewise worker agent.
- Support OMP 19.9 plan mode and single-value elicitation dialogs, retry lifecycle notes, displayed OMP notes, and tool intent/location metadata.
- Harden OMP approval boundaries: parent sessions reject an unexpected YOLO approval mode, and the guard revalidates final tool inputs and rejects inputs rewritten after validation and approval.
- Show every OpenRouter endpoint variant in the new-chat Route picker instead of collapsing a provider to one best endpoint, and pin the selected endpoint slug through OMP (`model@endpoint`). Labels include the endpoint provider/variant, 30-minute p50 output throughput, output price, and quantization; unavailable endpoints are listed disabled.
- Read per-endpoint 30-minute p50 throughput from OpenRouter's public endpoint statistics so the picker shows tok/s estimates without an API key. Missing metrics remain omitted and Optimal stays disabled unless an endpoint reports both throughput and completion price.
- Refresh the pinned `minimatch` dependency to 11.0.31 to clear the moderate compile-time CPU DoS advisory blocking the repository quality gate.

## 0.3.7

Patch release fixing storage-budget deadlocks and persistence integrity hazards, with a configurable state index budget and lossless review/image payload offload. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.9.0; Remote-SSH remains unvalidated.

### Included PRs

- [#241](https://github.com/qu-gg/linewise/pull/241) — fix(storage): recover from state budget halts and bound the state index

### Changes

- Raise the default state index budget from 64 MiB to 128 MiB and expose `omp.storage.maximumStateMiB` (32–1024 MiB, capped by `maximumTotalMiB`; applies on next extension activation). Large review bodies and inline images offload to integrity-checked private `state-payloads/` artifacts, including cumulative per-change and pre-eviction offload.
- Make persistence transactional and crash-tolerant: snapshots capture consistent state, failed writes roll back sessions/changes/metadata, immutable content-hash transcript versions commit before deletion, and failed commits clean newly written artifacts. Already-over-budget legacy state can shrink progressively without allowing budget ratchet.
- Losslessly spill live and protected sessions down to zero indexed turns while retaining restorable transcript pointers; missing or corrupted payload artifacts refuse load without overwriting state, and inspection/retention sizing uses the persisted index instead of inflated in-memory payloads.
- Replace the misleading protected-session storage error with actionable recovery guidance naming protected sessions and directing users to resolve or discard reviews, stop active work, archive/remove an unpinned session, or raise `omp.storage.maximumStateMiB`. Invalid storage settings fall back to finite safe defaults.

## 0.3.6

Feature release adding a configurable native-session storage budget and a context handoff path that starts a fresh session when the current OMP session reaches its budget. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#239](https://github.com/qu-gg/linewise/pull/239) — feat(storage): configurable native session budget and context handoff

### Changes

- Raise the native OMP session budget default from 32 MiB to 128 MiB and expose `omp.storage.maximumNativeSessionMiB` (32–1024 MiB, read live). Native export limits follow the configured cap.
- Refuse prompts that would grow a session already at its budget before creating a turn, while preserving the prompt and attachments. Session maintenance commands such as `/handoff` and `/compact` remain available at the cap.
- Replace the budget dialog's Compact dead end with **Continue in New Session**: OMP generates a handoff summary, a fresh session is seeded with hidden model-facing context, and the refused prompt and attachments return as an unsent draft. The original session and pending review remain intact, and failed handoff or seeding rolls back the new session.
- Preserve cancellation during the asynchronous native-budget preflight so Stop still produces a cancelled turn without sending to the provider.

## 0.3.5

Patch release adding opt-in dictation auto-send and making the dictation shortcut work across the VS Code window. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#237](https://github.com/qu-gg/linewise/pull/237) — feat(dictation): add opt-in auto-send and global shortcut

### Changes

- Add `omp.speech.autoSend` (off by default): after final dictation insertion, Linewise submits the composed draft through the normal prompt/queue path when the composer can send; otherwise the transcript stays in the draft.
- Make the dictation shortcut (`Ctrl+Shift+Space` / **Linewise: Toggle Dictation**) work whenever the VS Code window has focus: outside chat it focuses Linewise chat before toggling, and inside chat it works from any focused chat element.

## 0.3.4

Feature release adding local microphone dictation with a warm on-device recognizer, and hardening memory inspection, session controls and auto-compaction boundaries. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#232](https://github.com/qu-gg/linewise/pull/232) — fix(memory): harden inspector state and session identity
- [#233](https://github.com/qu-gg/linewise/pull/233) — fix(compaction): disable mid-turn compaction by default
- [#234](https://github.com/qu-gg/linewise/pull/234) — fix(sessions): stop background updates from rebuilding composer controls
- [#235](https://github.com/qu-gg/linewise/pull/235) — feat(dictation): add local speech-to-text with warm worker

### Changes

- Add local microphone dictation for prompts: composer mic button, `Linewise: Toggle Dictation` / `Ctrl+Shift+Space`, live partial text, explicit stop, and caret insertion with one undo step. Audio is processed locally by the bundled `sherpa-onnx` WASM worker and is never uploaded or persisted. The 71 MB Kroko English streaming model downloads only after explicit consent with per-file size/SHA-256 verification and atomic private install, or can be supplied offline through `omp.speech.modelPath`; Linux capture uses `parecord`/`arecord`/`ffmpeg` with process-group cleanup, and one recognizer worker stays warm per extension host.
- Disable OMP mid-turn auto-compaction in generated per-session configs (`compaction.midTurnEnabled: false`). Auto-compaction now runs at OMP's post-turn boundary instead of between tool-loop steps, while pre-prompt checks, failure recovery and subagent behavior remain OMP-owned.
- Keep composer controls stable during background session updates: only changed layout regions patch, preserving native selects, draft text, caret position and the open model picker; live session rows no longer repackage archive size on every snapshot.
- Harden memory inspection and settings: keep inspector selection tied to the active row, clear stale local files after mutations, close/recreate panels when the memory backend changes, preserve explicit `off` status, resolve explicit workspace policy ahead of inherited defaults, and track the durable OMP session id across resume.

## 0.3.3

Patch release for Linux OS attention notifications, optional notification sound and automatic workbench toast dismissal. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#230](https://github.com/qu-gg/linewise/pull/230) — fix(notifications): deliver Linux OS notifications by default with optional sound and toast auto-hide

### Changes

- Default `omp.notifications.delivery` to `auto`: Linux uses desktop notifications through `notify-send` when available, while macOS and Windows keep VS Code workbench toasts. Explicit `workbench` and `system` choices remain, and helper failures log one generic line before the workbench fallback.
- Add opt-in `omp.notifications.sound` for Linux system notifications using the fixed `message-new-instant` freedesktop sound hint; playback depends on the notification daemon and sound theme, and workbench toasts remain silent.
- Hide pending workbench attention toasts when the window regains focus instead of leaving them until manually dismissed; delivered OS notifications are unchanged.

## 0.3.2

Patch release for owned-browser safety and cleanup: approved password-field interaction, bounded browser actions, duplicate-paste prevention, and manual removal of archived sessions with historical review records. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#225](https://github.com/qu-gg/linewise/pull/225) — fix(archive): allow manual removal with historical review records
- [#226](https://github.com/qu-gg/linewise/pull/226) — feat(browser): allow approved password-field interaction
- [#227](https://github.com/qu-gg/linewise/pull/227) — fix(browser): bound stalled actions and show elapsed time
- [#228](https://github.com/qu-gg/linewise/pull/228) — fix(browser): prevent duplicate text on paste

### Changes

- Allow approved owned-browser interactions to target password fields without exposing their values; password/file fields remain unavailable to pick-to-chat.
- Show elapsed time and a 30-second stuck state on running browser cards. An approved action now has an end-to-end settle deadline, closes the owned page on expiry, and cannot leave the tool call pending; pending cards settle to Cancelled when their turn fails.
- Ignore native paste input in the hidden browser IME after the host paste is requested, preventing clipboard text from being inserted twice.
- Permit manual removal of archived sessions even when their historical review records are retained, while keeping pinned, pending-review and connected sessions protected.

## 0.3.1

Patch release for responsive streaming transcripts and clearer bash job-control cards. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#221](https://github.com/qu-gg/linewise/pull/221) — fix(chat): label bash job-control cards
- [#222](https://github.com/qu-gg/linewise/pull/222) — fix(chat): keep transcript scrolling responsive during streaming
- [#223](https://github.com/qu-gg/linewise/pull/223) — test(native): resume the restored normal session row

### Changes

- Coalesce streaming transcript patches into one animation frame, preserve the reader's offset when not following, and disable browser scroll anchoring so fast turns cannot pin the view above the live edge.
- Label bash `wait`, `output`, `stop`, `reveal` and `takeover` calls with their job id instead of rendering an empty command card; existing persisted cards get the same label.

## 0.3.0

Minor release for a bounded archive and storage model. Archived sessions now page full transcripts to disk instead of retaining inline turns, state pressure reclaims the oldest unpinned archive, and the session manager exposes the approved inline archive group. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#219](https://github.com/qu-gg/linewise/pull/219) — feat(storage): bound archived sessions and add inline archive controls

### Changes

- Archiving spills full turns to `transcripts/` and leaves only a pointer in `state.json`; restoring hydrates the complete transcript before resuming.
- The 64 MiB state budget spills older live turns and then removes the oldest unpinned archived session. Active, connected, running, pending-review, recovery, and pinned sessions are never removed automatically.
- A 256 MiB total footprint budget covers state, transcripts, attachments and native OMP files, with a 7-day archive TTL and a 24-hour upgrade grace window. `Keep` pins a session out of automatic removal.
- Add `omp.storage.maximumTotalMiB`, `omp.storage.archivedRetentionDays` and `omp.storage.autoEvictArchived`, plus the inline archive group with usage, chevron, archived rows and two-step Remove.

## 0.2.9

Patch release for live terminal-card progress and native tool input publication. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#216](https://github.com/qu-gg/linewise/pull/216) — feat(chat): show live progress and streamed commands on terminal cards
- [#217](https://github.com/qu-gg/linewise/pull/217) — feat(chat): publish native tool input before execution

### Changes

- Terminal cards fill in the streamed command as soon as it is known, show elapsed running time and last-output age, mark cards that stay silent for 30 s, and expose reveal/stop controls on the collapsed summary.
- Native bash, browser, fetch, editor, task, ask and memory tool blocks receive their command or bound request input from the host before execution, so transcripts name the action without waiting for a terminal stream.

## 0.2.8

Patch release for owned-browser persistence across Stop and failed prompts, restored 20 MiB agent screenshots, and clearer bounded bash controls. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#214](https://github.com/qu-gg/linewise/pull/214) — fix(browser): preserve owned pages across stops and widen bash waits

### Changes

- Keep owned-browser pages across Stop, aborted actions and failed prompts; only Close Owned Browser, session-owner changes, disconnect, reload, trust/history changes, or workspace-root changes revoke them.
- Restore the 20 MiB agent screenshot path; the native result guard no longer caps screenshots at roughly 512 KiB.
- Accept `waitMs` on bash `start` for bounded startup output and name the rejected bash field or action in validation errors.
- Accept an optional `pageId` on `browser show` without changing its behavior.

## 0.2.7

Patch release for bounded owned-browser actions with actionable target diagnostics. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#212](https://github.com/qu-gg/linewise/pull/212) — fix(browser): bound action waits and report unmatched or blocked targets

### Changes

- Bound agent browser interactions to 5 s and open/navigation to 30 s by default, with optional `timeoutMs` (100-120000) per request.
- Ambiguous selectors fail immediately with the match count and candidate summaries; hidden, disabled, covered or detached targets report tag/role/text, visibility, bounding box and Playwright's actionability reason while leaving the owned page open.
- Allow `press` without a selector to send the key to the page instead of being rejected as an unsupported request.

## 0.2.6

Patch release for inline-review navigation and minimap rendering, browser live-view polish, memory write approval, and larger context/image payloads. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#198](https://github.com/qu-gg/linewise/pull/198) — feat(memory): simplify onboarding and browsing
- [#199](https://github.com/qu-gg/linewise/pull/199) — feat(memory): add a pre-write memory approval card
- [#201](https://github.com/qu-gg/linewise/pull/201) — feat(memory): bypass approval in YOLO and show write badges
- [#202](https://github.com/qu-gg/linewise/pull/202) — feat(browser): let agents open the owned browser view
- [#203](https://github.com/qu-gg/linewise/pull/203) — feat(browser): modernize the live view surface
- [#204](https://github.com/qu-gg/linewise/pull/204) — fix(ci): retry transient native UI acceptance failures
- [#205](https://github.com/qu-gg/linewise/pull/205) — fix(ci): widen native UI retry coverage
- [#206](https://github.com/qu-gg/linewise/pull/206) — fix(review): refit wrapped deleted zones and improve inline review navigation
- [#207](https://github.com/qu-gg/linewise/pull/207) — feat(review): use native minimap for inline changes
- [#209](https://github.com/qu-gg/linewise/pull/209) — feat(context): raise OMP payload limits with private artifacts

### Changes

- Simplify memory onboarding and browsing; gate host memory writes on an explicit approval card unless the session is YOLO, and show bounded write badges in the transcript.
- Add the agent `browser show` action, then modernize the live view toolbar with find-in-page, fit/zoom, viewport presets and scroll-safe highlights.
- Refit wrapped deleted lines in inline review, add file/hunk navigation and native diff handoff, and replace the custom overview strip with Monaco's native minimap.
- Raise context-ingress limits without bloating session state: text snapshots to 5 MiB (16 MiB total), image inputs to 20 MiB, and a 24 MiB combined encoded-prompt budget. Large values are content-addressed private artifacts resolved at send/inspect time; pickers, clipboard paste, notebook images and agent browser screenshots use the shared image limit.
- Retry only transient native UI acceptance failures within the bounded release gate while preserving the first-attempt evidence.

## 0.2.5

Minor release for session-targeted prompts and Stop, scoped memory inspection and configuration, Linux attention notifications, and an interactive owned-browser surface with its own session grant. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#184](https://github.com/qu-gg/linewise/pull/184) — feat(memory): support full-row memory:// reads
- [#185](https://github.com/qu-gg/linewise/pull/185) — feat(memory): add scoped memory inspector
- [#189](https://github.com/qu-gg/linewise/pull/189) — fix(session): route prompts and Stop to their owning session
- [#190](https://github.com/qu-gg/linewise/pull/190) — feat(notifications): deliver attention through Linux notify-send
- [#192](https://github.com/qu-gg/linewise/pull/192) — feat(browser): add live interactive owned-browser surface
- [#193](https://github.com/qu-gg/linewise/pull/193) — feat(browser): complete canvas input, clipboard, find and accessibility
- [#194](https://github.com/qu-gg/linewise/pull/194) — feat(memory): resolve workspace backend policy and true off
- [#195](https://github.com/qu-gg/linewise/pull/195) — feat(browser): add a browser session grant and YOLO consent bypass
- [#196](https://github.com/qu-gg/linewise/pull/196) — feat(memory): add workspace memory configuration UI

### Changes

- Bind prompts, Stop and queued-message cancellation to the session that owns the prompt. A response that arrives after focus moved is ignored, and an explicit message rejects a prompt for a session that is not connected instead of mutating the newly focused one.

- Read complete Mnemopi rows through `memory://`, then add a scoped inspector that previews the active session's memory and opens a read-only detail panel. Memory policy is workspace-scoped and can be inherited, off, local, or resolve to an unsupported backend; `off` is a true disabled state, and the configuration UI applies policy, auto-recall and auto-retain without writing OMP's global configuration.

- Deliver attention through Linux `notify-send` only when the window is unfocused or the backend reports unavailable, while keeping the existing in-window attention state.

- Add a live interactive owned-browser surface with canvas input, clipboard, find and accessibility support. A separate `browser-session` grant uses its own second in-card confirmation and never widens command, file, temp-root or read grants; YOLO can bypass the optional browser grant, and disconnect, window reload, permissions reset or history rollback revokes it.

## 0.2.4

Patch release for sessions that could look stuck after a completed turn, truthful memory status, and release-gate hardening. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#178](https://github.com/qu-gg/linewise/pull/178) — test(history): align interrupted-turn recovery with the no-boundary contract
- [#179](https://github.com/qu-gg/linewise/pull/179) — feat(memory): report truthful OMP memory status
- [#180](https://github.com/qu-gg/linewise/pull/180) — feat(release): preflight, native CI gate and resumable acceptance
- [#181](https://github.com/qu-gg/linewise/pull/181) — fix(ui): recover sessions that look stuck after a completed turn

### Changes

- Stop marking webview state as delivered when `postMessage` fails: a failed or rejected state post invalidates the patch caches so the next publish resends the full turn, and tool, plan and agent-image updates bump the turn revision so terminal tool statuses always reach the transcript. A completed `read` no longer leaves the session looking busy until a window reload.

- Report the requested and effective OMP memory backend, availability, scope/auto-recall/auto-retain flags and exposed tools from a host-owned presentation; requested `off` is shown as off, and unavailable backends are labelled instead of claiming local memory is enabled.

- Add a sub-minute release preflight, resumable named `release:accept` phases bound to the exact commit and VSIX checksum, bounded native-driver retries with retained evidence, and deterministic VSIX packaging. The required Native Release Gate now runs on every pull request and main push.

- Align the interrupted-history integration test with the no-boundary recovery contract.

## 0.2.3

Patch release for ACP, terminal, session-transition and storage hardening; workspace-root boundaries for command readers and delegated edits; and review/state-patch performance. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#149](https://github.com/qu-gg/linewise/pull/149) — fix(delegation): reconcile child roster status and retire at finish
- [#163](https://github.com/qu-gg/linewise/pull/163) — fix(security): bind file grants and approvals to the owning session
- [#164](https://github.com/qu-gg/linewise/pull/164) — fix(acp): enforce request deadlines and settle Stop before history probing
- [#165](https://github.com/qu-gg/linewise/pull/165) — fix(session): make connect and disconnect transitions atomic
- [#166](https://github.com/qu-gg/linewise/pull/166) — fix(terminal): settle completion on leader exit with escaped stdio
- [#167](https://github.com/qu-gg/linewise/pull/167) — fix: harden ACP stdio, session updates and browser close cleanup
- [#168](https://github.com/qu-gg/linewise/pull/168) — perf: drop review text hashing and coalesce review persistence
- [#169](https://github.com/qu-gg/linewise/pull/169) — perf: send attachment-free block-level state patches
- [#170](https://github.com/qu-gg/linewise/pull/170) — perf(review): coalesce external review refresh events
- [#171](https://github.com/qu-gg/linewise/pull/171) — perf(terminal): retain output in a bounded byte ring
- [#172](https://github.com/qu-gg/linewise/pull/172) — fix(rules): confine reader auto-approval to the workspace root
- [#173](https://github.com/qu-gg/linewise/pull/173) — fix(delegation): confine child edit targets to the workspace root
- [#174](https://github.com/qu-gg/linewise/pull/174) — fix(review): rebuild path guards when workspace folders change
- [#175](https://github.com/qu-gg/linewise/pull/175) — fix: apply low-risk audit hardening
- [#176](https://github.com/qu-gg/linewise/pull/176) — fix(storage): reclaim controller slots and bound child events

### Changes

- Reconcile the delegated-child roster with the runtime subagent lifecycle: `completed`/`failed`/`aborted` events merge by task id, a child still running when the parent scope retires is recorded as `stopped`, and late events cannot mutate the retired turn. The bounded roster stays on its turn under the existing retention flow.

- Bound ACP initialize and history exchanges at 15 s and session new/load/fork at 20 s with `stopWaitingOnCancel`, surfacing `OMP <method> timed out after <ms>ms.` instead of waiting forever. Stop now aborts the pending `session/prompt`, settles the turn before any history probe, and skips that probe when cancelled; a failed connect releases its operation so Edit/Retry and reconnect are not blocked.

- Claim the session operation before clearing grants, approvals or route state, so a refused Connect is inert. Disconnect now stops upstream first, aborts and waits for the active prompt to settle through the normal operation lifecycle, and keeps late callbacks from retiring a turn; failed disconnects reset the ending latch, and Stop tolerates an already-closed ACP transport without surfacing a cancellation error.

- Settle pipe-terminal completion on leader exit and close owned stdout/stderr after the bounded process-group check, so an escaped `setsid`/daemon descendant cannot hold `close`, Stop, disconnect, reconnect or extension deactivation open. Cleanup errors remain latched and observable.

- Attach bounded ACP stdio error handling, ignore malformed session-update notifications before they can mutate a turn or usage, and release a rejected owned-browser close so the next bind/revoke succeeds while the cleanup failure is reported once.

- Key revisioned review caches on `id:revision:state` without hashing file text, exclude in-flight chunk revisions from transcript signatures, and coalesce review persistence over a 250 ms window with flushes on review actions and operation settlement.

- Send attachment-free, block-level state patches for changed turns; streamed patches resend only changed blocks, while the webview merges them in place and caches sanitized Markdown for retained blocks.

- Coalesce review-file refreshes from editor and filesystem events into one 150 ms task, with immediate refreshes for review open/Keep/Discard/Undo/reset and the final debounced refresh observing current disk bytes.

- Replace terminal output string concatenation with a bounded UTF-8 byte ring shared by the pipe and PTY terminals. Appending only enqueues the incoming chunk, snapshots allocate only on demand, and truncation/byte-limit behavior is unchanged (100k 64 KiB-limit chunks: ~4.9 s → ~144 ms local).

- Rules mode now auto-approves reader commands (`ls`, `cat`, `head`, `tail`, `wc`, `grep`, `pwd`, `find`, `rg`) only when their path arguments canonicalize inside the trusted workspace root. Absolute/outside paths, `~`, `..`, escaping symlinks, recursive scans outside the root, and command substitution prompt; explicit allow rules and Allow All/YOLO are unchanged.

- Enforce the delegated child workspace boundary on `edit`: every hashline/file target is canonicalized and refused before execution when it is outside the child root, a symlink escape, traversal, or a private artifact path. Inside-workspace edits still flow to the parent review journal with `provenance.child`.

- Rebuild the review `PathGuard` root set on workspace-folder changes. Removed roots immediately classify as outside, and pending changes under a removed root are marked `conflict` so they are not offered for application; symlink canonicalization and control-path refusals remain in the guard.

- Audit hardening: child status uses own-key lookup, malformed question answers raise a stable bounded error without discarding the question, review recovery rethrows operational filesystem failures, verification evidence caps multibyte output by UTF-8 bytes, the 256-path read-approval cap is documented/actionable, hidden-view post failures no longer cancel live approvals, session cache maps are pruned, `loadOlder` stops at the available transcript, `#file:` opening canonicalizes symlinks, and stale release/delegation claims are corrected.

- Reclaim per-session `controller-*` directories when their controller slot retires or its session is deleted, leaving live slots untouched. Bound `children.jsonl` to 512 KiB by retaining a trailing complete-line window and use a cached index for repeated `ChildRegistry.has()` lookups instead of reparsing and duplicating the whole file.

- Add a host-owned memory presentation to the snapshot so the composer chip and Session Info report the requested and effective OMP backend, known scope/auto-recall/auto-retain flags, and exposed tools instead of an unconditional “Memory enabled” claim. Unsupported or failed memory states render `Memory: Unavailable`, and the status clears on disconnect.

## 0.2.2

Patch release for cancelled-prompt recovery, readable delegation failures, a session-scoped command grant, an owned-browser editor tab, and a patched DOMPurify range. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#143](https://github.com/qu-gg/linewise/pull/143) — fix: recover cancelled prompts, readable delegation errors, patched DOMPurify
- [#144](https://github.com/qu-gg/linewise/pull/144) — fix(ui): drop the persistent Optimal unavailable status line
- [#145](https://github.com/qu-gg/linewise/pull/145) — feat(commands): add a session-scoped Allow All Commands grant
- [#146](https://github.com/qu-gg/linewise/pull/146) — fix(chat): keep the answer visible under a trailing compaction
- [#147](https://github.com/qu-gg/linewise/pull/147) — feat(browser): open the live owned browser in an editor tab

### Changes

- Let the greyed **Optimal** row be the only unavailable signal in the OpenRouter Route picker. The persistent `Optimal unavailable: ...` status line and its CSS are removed; the disabled option keeps its reason in `title`, and a launch-time reset to Auto still surfaces its bounded notice.
- Add **Allow All Commands in This Session** to command approval cards. A second in-card confirmation records a host-owned grant bound to the exact session/owner; later ordinary commands run without another dialog while explicit deny/ask rules and the YOLO safety denylist still apply. The grant clears on Stop, disconnect, session change, reload, trust change, or history rollback and never covers files, fetch, browser actions or credentials.
- Keep a finished turn's answer outside the collapsed activity when a snapcompact compaction is committed afterward; the compaction notice renders beneath the answer instead of hiding it.
- Add a live **Owned Browser** editor tab that mirrors the focused session's current Playwright page with its URL, title and a bounded viewport PNG. It refreshes on browser changes and clears on Stop, **Close Owned Browser**, disconnect, session/owner switch, trust/root change or history rollback without polling while hidden; the mirror is read-only and exposes no CDP, page scripts or browser profile.
- Fix cancelled prompts that never bound a native history entry. Edit and Continue restores the prompt as a draft locally, Retry resends it, and no native rewind is attempted; prompt-row actions also render for cancelled and failed last turns.
- Keep native history controls available when a post-cancel history probe fails transiently. Only a lost capability update disables them.
- Report delegated-task validation failures with the failing path and reason instead of the collapsed `input Invalid input`.
- Raise the direct DOMPurify range to `^3.5.0` so the Monaco-resolved copy stays outside GHSA-hrxw-jjj6-2g2j.

## 0.2.1

Patch release for consistent live-session focus and action routing, clearer internal-URI read refusals, and bounded release acceptance. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#133](https://github.com/qu-gg/linewise/pull/133) — fix(read): explain internal URI rejection and subagent output route
- [#140](https://github.com/qu-gg/linewise/pull/140) — feat(sessions): focus and interact with any live session while others run (SES-02)
- [#141](https://github.com/qu-gg/linewise/pull/141) — perf(release): bound acceptance gates and parallelize crash stages

### Changes

- Focus a running session and interact with it while another session runs. Opening or switching sessions no longer changes the active session, and archive, rename and restore actions remain target-specific with exact-session refusal messages.
- Keep pending approval and question indicators visible for background session work, retire exact targeted requests, and require an explicit resume target for non-live sessions. Disconnecting or switching focus no longer clears another session's pending controller state.
- Explain control-plane and subagent internal-URI read refusals with the supported local output route instead of an opaque invalid-path error.
- Run independent hard-crash/reopen stages with bounded parallelism, print per-step gate timings, and enforce a configurable thirty-minute release-acceptance deadline that terminates a stalled process group without writing an attestation.

## 0.2.0

Feature release for bounded per-chunk session work, split transcript persistence, and proactive OMP compaction policy. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated. Human smoke is approved for this release.

### Included PRs

- [#124](https://github.com/qu-gg/linewise/pull/124) — feat(delegation): bridge child writes and show bounded child roster
- [#125](https://github.com/qu-gg/linewise/pull/125) — feat(perf): bound per-chunk session work and transcript cost
- [#127](https://github.com/qu-gg/linewise/pull/127) — fix(chat): resync webview after reload and clear nulled chrome

### Changes

- Split persisted session transcripts into bounded state windows plus per-session transcript files, hydrate older turns on demand, start 100-session stores without loading every transcript, enforce turn/byte retention, and turn the 32 MB native-session refusal into Export/New Session/Compact actions.
- Surface OMP compaction percentage, keep-recent and reserve budgets, and append one visible compaction marker with method and token counts while preserving provider-reported context usage.
- Resync the full webview snapshot after reload or session refresh, and send explicit nulls for cleared approvals, questions and active-editor context offers so stale chrome cannot survive a state patch.
- Add opt-in `omp.diagnostics.performance` output-channel telemetry for the
  per-update handler, snapshot, review diff, state save, queue depth, event-loop
  lag, postMessage bytes and webview frame timings.
- Add a deterministic 500-turn, 1000-tool-block, 200-change replay plus webview
  frame telemetry tests; no model inference or paid provider request is required.
- Let delegated OMP children write text files through the parent review journal
  with opaque child provenance, instead of refusing `write` before execution.
- Show a bounded per-turn child roster/transcript (eight children, 32 events
  each) from guard-recorded `read`/`write`/`grep`/`glob`/`edit` activity.
- Keep a child's terminal, browser, fetch, task, rename, code-action, notebook,
  memory, and per-child Stop authority disabled.

## 0.1.18

Patch release for the reproducible README flow capture, production-focused dependency audit, and CI task-cancellation reliability. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

### Included PRs

- [#120](https://github.com/qu-gg/linewise/pull/120) — docs: add reproducible native flow GIF (UX-11)

### Changes

- Add `npm run capture:readme-gif`, which drives the real extension host with
  the guarded scripted OMP fixture and records eight native frames. It writes
  the bounded `linewise-flow.gif`, a static poster, the refreshed matched
  transcript, and a manifest with versions, frame hashes, encoding details, and
  the zero-inference boundary.
- Scope CI and local release acceptance audits to shipped production
  dependencies; the remaining dev-only `node-gyp`/`tar` advisory cannot be
  patched without breaking native `node-pty` builds.
- Wait for the cancelled native task process to be reaped before asserting it is
  gone, removing a CI race without weakening the hang check.

## 0.1.17

The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

- Preserve the persisted active session when a fresh New Session fails before
  connecting. Previously, a failed startup from a fresh window cleared the
  active-session marker even though the saved session was still available.

## 0.1.16

Feature release for inline file-reference chips, Seti file icons, TeX math, live-model validation, and image-activity collapse. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

- Collapse completed turns that contain agent images. Image previews remain
  available when the completed activity is expanded, and running image turns
  stay open.

- Turn inline code file paths in model Markdown into compact file-reference
  chips with a bundled Seti file-type icon, basename and a dimmed line/column
  suffix. A reference such as `` `src/foo.ts:12:3` `` opens the workspace file at the
  requested line and column, and its full path stays available on hover; fenced
  code, link labels, URLs and non-file code stay literal. The host rejects
  traversal, paths outside the workspace, directories, missing files and
  invalid positions without prompting for additional authority.

- Render inline `$...$` and display `$$...$$` TeX in model answers and thought
  blocks with a bundled, network-free KaTeX MathML renderer. Code spans, fenced
  code, links, raw HTML, escaped dollars and currency-like text stay literal;
  unsupported or malformed TeX falls back to readable source. KaTeX output
  passes the existing DOMPurify boundary with MathML tags and attributes only,
  so no scripts, event handlers, URLs, inline styles or external images are
  introduced.
- Add a tiered cheap/free live-model matrix with `live:smoke`, multi-model
  selection, USD/latency accounting, sanitized per-model reports, explicit
  capability/provider/budget/infrastructure failure classes, and semantic
  live-workbench UX screenshots. UX assertions cover transcript hierarchy,
  composer draft/queue state, Session Info cost/context and compaction
  thresholds, and completed terminal labels. The lane stays opt-in, private,
  local/on-demand, and outside fork CI; paid runs require separate budget
  approval, and hosted/periodic automation is out of scope.
- Classify failed live tool calls and missing expected read authority as
  `model-capability`, and document the private failure-triage checklist.
- Refresh `cross-spawn` and upgrade KaTeX to 0.19.1 to clear required audit advisories.
- Keep managed shell `output`, `wait`, and `stop` calls usable when the
  flattened provider schema also sends run-only fields such as `command`.
  Those fields are ignored before dispatch, so an owned job can always be
  stopped and its terminal slot released.

## 0.1.15

Patch release for shebang-preserving native edits. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

- Allow native edit, write, move, and rename to preserve an existing leading
  interpreter shebang. Introducing a shebang is still refused, so scripts
  remain editable without granting executable-bit authority.
- Compare native mutation postimages against their captured preimages and cover
  the behavior in focused host and rename tests.

## 0.1.14

Feature release for parallel sessions, bounded terminal cleanup, and controlled release promotion. The acceptance profile remains Linux x64 with VS Code 1.147.0 and OMP 19.2.1; Remote-SSH remains unvalidated.

- **New Session** now always starts another independent OMP child. The previous
  session stays live until disconnected or archived, and the picker flags
  background sessions waiting on an approval or question.
- Wait for an owned terminal process group to disappear before reporting exit,
  and fail closed if its bounded cleanup deadline expires, so background
  descendants cannot outlive `waitForExit`, `kill`, or `release`.
- Add a controlled `promote` release phase. It verifies the exact published
  prerelease assets, tag/checksum binding, and a post-publication
  installation/smoke record before clearing `prerelease` and marking that tag
  latest.

## 0.1.13

Feature release for concurrent sessions, native delegation, host identity groundwork, inline questions, elevated web fetch, and live-model validation.

- Render pending and completed agent questions at their `ask` tool position,
  including between surrounding tool activity, instead of at the end of the
  transcript. Completed asks collapse to bounded, read-only answer summaries.
- Auto-approve web `fetch` URL/redirect consent under **Allow All** and
  **YOLO**. Rules/Ask still prompt for every URL and redirect; browser consent
  remains independent.
- Allow opt-in live validation against exact free OpenRouter models. Add a
  no-inference catalog doctor and a local matrix runner over the existing
  real-model workflows, with separate budget/provider/workflow classification
  and an optional paid fallback for provider limits; this remains separate from
  fork CI and release gates.
- Fix native OMP `task` approval in real sessions. OMP's task approval bypasses
  ACP `session/request_permission`; the generated config now auto-approves the
  tool while the Linewise guard still validates the delegation shape and child
  tools. Live matrix subagents are pinned to the selected model, and concurrent
  guard writes use unique temporary files.
- Tell host and delegated child models that read paths must be non-empty and
  that `.` is the workspace root.
- Wait for an owned terminal process group to disappear before reporting exit,
  and fail closed if its bounded cleanup deadline expires, so `waitForExit`,
  `kill`, and `release` cannot finish while a background descendant is still
  live.
- Add a multi-session workbench lane. **New Session** always starts another
  independent OMP child with its own operation gate, prompt/Stop lifecycle,
  permission mode, follow-up queue, owned terminal/browser pages, grants,
  approvals/questions, context limit and unique mutation/history/config roots.
  The previous session stays live until it is disconnected or archived. Selecting
  a live session changes the visible conversation and input target without
  disconnecting the others; review remains active-only and window-serialized.
  Live sessions are protected from delete/retention, and
  root/reload/archive/dispose paths retire every controller. A browser page
  handle is rejected by another session, and closing one session revokes only
  that session's owned pages.
  The picker flags background sessions waiting on an approval or question, and
  New Session remains available while another session is prompting.
- Recover from terminal cleanup failure without requiring an extension reload.
  The failed tool scope is quarantined, its cause is reported, and reconnecting
  or sending the next prompt creates fresh tools while preserving the session.
- Enable native OMP `task` for delegated subagents. The child may use `read`,
  `grep`, and `glob` inside its workspace, plus `edit` through the parent review
  gate. Child edits carry an opaque child session id and remain in the parent's
  pending Keep/Undo journal; the child never owns a separate review. Shells,
  terminals, web, browser, questions, task spawning, rename, code actions,
  notebook edits, todo, memory tools, `write`, `move`, and `delete` are blocked
  before execution.
- Rename the VS Code task runner extension tool from `task` to `workspace_task`
  so the native OMP `task` tool can be enabled without a name collision.
  `workspace_task` keeps its exact-name/source schema and approval path.
- Add a deterministic local host-identity and simulated remote profile. Local
  and `vscode-remote` roots/storage are identified strictly; mixed or
  ambiguous authorities refuse before OMP discovery, spawn, or terminal
  creation. Remote storage is host-marked with owner-only modes, remote URI
  paths are canonicalized under their authority, and remote review bytes stay
  isolated from local files while dirty/CRLF/conflict refusals remain
  explicit. The fixture records fake exec/spawn attempts and never starts a
  process. This is local contract evidence only, not Remote-SSH support; a
  named real host remains SSH-12.
- Add a deterministic native child fixture that starts OMP's real child runtime
  with a fake provider and no network. It checks guard loading, exact child tool
  scope, outside-root/private/mutation refusal, and parent Stop abort.
- Append a bounded, runtime-reported child usage/status summary to the parent
  `task` result. It shows only child fields OMP reports (`id`, agent, status,
  tokens, context window, input/output) and hides unknown values instead of
  inventing zeros. The parent footer remains aggregate-only. The native fixture
  now starts two children and verifies parent Stop aborts both.
- Auto-approve guard-bounded native `task` calls in the generated OMP config so
  delegation reaches the guard instead of OMP's ACP elicitation prompt, and accept
  the inert empty `context` that batch-capable models attach to a single task.
  Add a two-turn real-model live case for child read, reported usage,
  parent-reviewed edit, and Discard.
- Isolate the managed-shell Node shim by host version and rewrite it from the
  current executable, so a stale shim from another VS Code host cannot pin an
  older Node runtime.

- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH remains unvalidated.

## 0.1.12

Feature release for session cleanup, sticky elevated permissions, and dynamic context limits.

- Stop history edits and retries from creating duplicate live sessions. The
  pre-edit conversation is still retained for recovery, but it is archived and
  appears only under **Show archived**; restore it before reopening. This also
  applies to the recovery copy made by **Retry**.
- Keep **Allow All** and **YOLO** across **Edit and Continue**, same-session
  **Retry**, and forked conversations. Elevated modes reset only on extension
  reload or a workspace trust change.
- Keep the chat composer between two and eight visible lines and scroll within
  it as a draft grows, including in narrow side panels.
- Add a **Context limit** selector beside Thinking. It reads the selected
  model's `contextWindow` from local `omp models --json` catalog data and offers
  128K, 256K, 512K, and **Max** (the model cap). Choices above the model window
  are disabled; a saved request above it selects Max. The control is enabled only
  for a connected, idle session with a known cap. Selecting a value updates the
  machine-scoped `omp.context.compactionThresholdTokens` setting and reconnects
  the current session so its generated config uses the new threshold. **Max**
  writes `-1`, leaving OMP's model-derived limit unchanged. OMP still caps
  context at the model's real window. The old startup-only limitation and the
  note that OMP may override the requested value are gone.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH remains unvalidated.

## 0.1.11

Feature release for composer reliability, bounded transcript images, and richer OpenRouter routing.

- Grey out the OpenRouter **Optimal** route and explain why when no provider
  reports both throughput and completion pricing. The reason is a status
  affordance described by the route picker, not only a tooltip. A catalog
  refresh that removes all eligible providers resets a pending Optimal route
  to Auto with a short notice instead of launching a stale route.
- Show each OpenRouter provider's 30-minute p50 throughput, output price, and
  representative endpoint quantization in the new-chat Route picker. Compact
  option labels keep the provider identity separate from metrics; full titles
  list the best endpoint and every endpoint/quantization variant. Missing
  values are omitted from labels and explained in titles, never invented.
- Make composer editing predictable: bounded undo/redo survives full webview
  rerenders and prompt recall, Home/End and word navigation stay native,
  caret/selection/scroll survive state updates, and the textarea auto-grows
  within its bounded height.
- Render one bounded agent-supplied PNG/JPEG/WebP image from an agent message,
  thought, or tool result in the transcript. Images use validated `data:`
  markup, escaped alt/caption text, and an explicit **Open** action; invalid or
  oversized content leaves a short note. Images persist with the turn, Markdown
  images stay closed, the chat CSP permits only `img-src data:`, and transcript
  images are never resent to the model or treated as provider image support.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.10

Review-focused release for Local-style inline parity and resilient pending edits.

- Add Local-style review navigation and editing to the full-file inline editor:
  wrapped proposed text, added/removed overview marks with a draggable
  viewport slider, VS Code diff theme tokens, and edit-before-Keep proposals.
  Edited proposals remain pending review content until Keep, support Reset to
  suggestion, and keep whole-file Keep/Undo available while hunk controls are
  disabled. The review journal records the exact applied bytes.
- Rebase pending file reviews across external formatter, command, or user
  edits instead of blocking the next agent edit. The next write continues from
  current disk; Keep accepts the current file and Undo restores the recorded
  original baseline. Moves, unreadable files, and incomplete journal
  operations remain explicit conflicts.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.9

Feature release for actionable review, provider routing, and agent workflow hardening.

- Add **Optimal** to the new-chat OpenRouter Route picker. It ranks eligible
  providers by 30-minute p50 output throughput per completion token, uses each
  provider's best eligible endpoint, and resolves to a real `model@provider` at
  launch. OpenRouter only exposes throughput to authenticated catalog requests,
  so Optimal is shown disabled with an explanation when the public catalog has
  no metrics; Auto remains the default.
- Recover stale file reviews instead of blocking: an external revert to the
  review baseline supersedes the pending record, a file returned to the
  postimage restores it, and Discard is a no-op when disk already matches the
  baseline. A failed native host commit invalidates captured read snapshots so
  the fresh-read retry can proceed.
- Show only live, non-identical pending edits in the Changes list and session
  pending-review totals. Conflict and no-op journal records stay available for
  recovery but no longer appear as actionless Keep/Undo rows.
- Run agent-owned shell commands on the VS Code host Node runtime. `auto`
  detects `.nvmrc`, `.node-version`, or `package.json` engines; `host` and
  `system` are explicit overrides. Commands receive `LINEWISE_NODE`, and the
  user's integrated terminal is unchanged.
- Add **Linewise: Prepare Pull Request**. It requires a clean branch that is not
  behind `origin/main`, runs the repository check/verify/test script with the
  host runtime, and copies a PR body with captured verification evidence. It
  does not create, push, or merge the pull request.
- Append a short trusted Linewise instruction baseline to every agent session,
  including fresh repositories with no agent file. Repository `AGENTS.md`,
  `.omp/AGENTS.md`, or Copilot instructions are appended after it.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.8

Feature release for Local-style chat controls and in-place retry.

- Finish the Local transcript/composer pass: Start Over with its divider
  treatment, `Default permissions`, completed status and exact diff stats,
  clickable tool headers, tool-type icons, semantic tool-chain summaries,
  distinct search phrase/file labels, denied/skipped outcomes, and a narrower
  status bar that keeps the permission label readable.
- Add **Retry** to the latest completed answer. It rewinds and resends the same
  prompt in the same session, preserving attachments, pending file review, and
  the active command-permission mode. Manual Edit/Fork history rollback still
  resets elevated modes. Retry refuses stale, running, missing, or blank-prompt
  targets and never creates an active fork.
- Refresh the native 600x900 and 1440x900 comparison captures and provenance,
  and add `npm run capture:docs` for an isolated, toast-cleared docs capture.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.7

Feature release for transcript/streaming UX and prompt reuse.

- Show observed output throughput and first-text delay in Session Info. The
  estimate uses measured agent-text timing and output characters, pauses during
  thought/tool phases, stays unknown without data, and does not issue an extra
  model request or invent provider token claims.
- Recall previous prompts with Up/Down in the composer. The active session
  traverses newest-first, then recent same-root sessions add a bounded,
  deduplicated list; the in-progress and per-session drafts survive, and the
  prompt-edit field and IME/selection cases are guarded.
- Modernize the transcript toward the Local workbench reference: role identity,
  persistent answer actions, scannable activity/tool status, restrained
  theme-token styling, and patch-based render batching that preserves scroll,
  focus, selection, and disclosure state.
- Stream live owned shell/tool output into the chat tool card with explicit
  Live/Truncated badges and bottom-only auto-scroll. Output is correlated to an
  exact block, bounded and UTF-8-safe, retired on Stop/session change/takeover,
  and never persisted as the authoritative ACP result.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.6

Feature release for the inline command-permission menu.

- Replace the native Quick Pick and modal warning flow with a menu that expands
  inside the chat above the status bar. It keeps the current mode visible,
  lists Ask, Rules, Allow All and YOLO with descriptions, and opens user command
  rules from the same panel.
- Keep elevated permission safety explicit: Allow All and YOLO require their
  warning and an Enable step inside the menu, and the host still refuses an
  unconfirmed elevation and rechecks trust and command-cleanup state.
- Keep the selected permission mode across new chats and reconnects, including
  the first prompt after connecting. Elevated modes reset on extension reload,
  workspace trust change, or history rollback; a prompt blocked by an in-flight
  permission change now reports that boundary directly.
- Preserve host-side read, write, permission and terminal failure reasons in ACP
  responses. A denied write or pending-review conflict no longer reaches the
  model as only `Internal error`.
- Prevent duplicate session records: a fresh connect reuses an existing native
  identity, replaces an idle empty chat only when it has no turns, pending
  review, or attached context, rolls back a failed post-bind connection without
  losing staged context, and clears a stale active id on load. New Session does
  not carry the replaced chat's unsent composer text; attached context is
  protected. The picker labels an active empty chat as New Session and keeps
  inactive empty records that hold an unsent draft or attached context reachable.
- Upgrade the tested OMP profile to 19.2.1. Runtime preflight accepts newer
  19.x releases; release acceptance remains pinned to the tested version.
- Treat only a leading interpreter shebang as an executable-bit mutation. A
  `#!` literal elsewhere in a file no longer blocks native edit, write, move or
  rename review.
- Make a repeated `bash` stop on an already released managed job a no-op instead
  of reporting an unknown terminal.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 19.2.1 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.5

Feature release for the responsive session picker and browser hardening.

- Replace the tabbed session manager with a VS Code-style session picker:
  `Today`, `Yesterday`, `Last 7 days`, and `Older` groups, relative activity,
  pending-review diff totals, search, and an optional Archived group. Panels at
  least 620 px wide show the picker beside the chat as a remembered, collapsible
  sidebar; narrower panels keep the full-surface picker.
- Harden OMP-owned Playwright launch: use `omp.browser.executablePath`, then
  pinned Chromium, then common system Chromium/Chrome/Brave executables, with an
  actionable error when none launch. Add **Linewise: Open in VS Code Browser**
  for a user-visible integrated-browser tab of the current page URL; it is not
  agent-controlled and does not synchronize state.
- Fail fast when a stale mutation broker owner is no longer running, instead of
  waiting for an outside-workspace read or mutation response that cannot arrive.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 18.21.0 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.4

Patch release for native edit provenance and recoverable retries.

- Fix native edit provenance: pin OMP's child process to hashline read/edit mode,
  share OMP's session edit store when available, record the requested read range
  when the body has no hashline lines, keep the read snapshot after recoverable
  validation errors, serialize unawaited read results before edit, and refuse a
  dirty open buffer before staging. Directory listing remains an OMP read-tool
  capability above the file-only ACP text read.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 18.21.0 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.3

Patch release for clipboard image context.

- Paste PNG, JPEG or WebP images directly into the composer to attach them as
  explicit context. The webview reads clipboard pixels, the host validates and
  stores one bounded batch, and the existing composition path sends the image
  with the submitted prompt and history replay. Text pasted alongside an image
  is inserted into the draft.
- Keep the existing limits: up to eight attachments, 512 KiB per image and 1 MiB
  of images in total. Oversized or unsupported clipboard data stays local and
  reports the reason without changing the current attachments.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 18.21.0 acceptance profile.
  Remote-SSH, multi-root lifecycle and other platforms remain outside that
  profile. No Marketplace distribution is included.

## 0.1.2

Patch release for new-chat OpenRouter provider routing.

- Add new-chat OpenRouter upstream provider selection. A secondary route picker lists providers from OpenRouter's public endpoint catalog, defaults to Auto routing, and pins the selected provider when the first prompt starts a new OMP session. Route changes are unavailable after a chat has turns. OMP 18.21.0 records the base model, not the upstream route, in its session journal, so resuming returns to Auto routing.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 18.21.0 acceptance profile. Remote-SSH, multi-root lifecycle and other platforms remain outside that profile. No Marketplace distribution is included.

Release status is recorded by the matching GitHub tag and published prerelease.
Publication requires the release gates; the source version alone does not mean
that a release exists.

## 0.1.1

Patch release for the provider model picker and tool-schema compatibility.

- Add a searchable, provider-grouped inline model picker with keyboard navigation, focus and scroll preservation, and an on-demand catalog. It replaces the native QuickPick.
- Reuse the last active model for new sessions; an exact `omp.model` seeds the first session. Provider authentication and credentials remain owned by OMP.
- Flatten provider-facing bash/browser/editor tool schemas to object roots so OpenAI-compatible providers such as OpenRouter Terra accept the full tool catalog. The runtime validators remain authoritative for action-specific fields and approval paths.
- Disclose that switching to a model from another provider sends subsequent prompts and conversation context to that provider.
- Keep the local Linux x64, VS Code 1.147.0 and OMP 18.21.0 acceptance profile. Remote-SSH, multi-root lifecycle and other platforms remain outside that profile. No Marketplace distribution is included.

## 0.1.0

Linewise's first public-release candidate: an early local-Linux x64 preview.
The matching GitHub release records publication and provides the accepted VSIX
and checksums. No Marketplace distribution is included.

- Adopt the selected Line Decisions artwork in the README and extension package.
  Keep the owner's personal motivation section verbatim.
- Provide OMP/ACP chat, explicit context, model controls, questions, Stop and
  conversation history through public VS Code APIs.
- Review text changes hunk by hunk in a full-file editor with floating Keep/Undo;
  preserve accepted baselines, pending review on reload and stale-change refusal.
  Creation, deletion and moves use whole-operation review.
- Keep command Rules/Ask and explicitly confirmed session permissions, independent
  file/web consent, private local storage and owned-process cleanup. Commands run
  with host permissions, not in an OS sandbox; shell effects are not undoable.
- Preserve extension ID `vs-omp-local.vs-omp` and the `omp.*` settings/commands.
  Require trusted local Linux x64, VS Code 1.146.0 and separately installed OMP
  18.21.0. Remote-SSH, multi-root lifecycle, other platforms/providers and broad
  accessibility support remain unvalidated.
- Retain checksum-bound hosted candidate/native/install/update acceptance and
  manual smoke gates. Install/update manually; no previous published rollback
  package exists for this first release.

## 0.0.2

Historical private Linewise local-Linux x64 candidate; never publicly released.

- Adopt Linewise as the public name while preserving the extension identity,
  command/settings IDs and persisted compatibility. Add public contributor,
  security, attribution, roadmap and focused development/tool documentation.
- Make manual release authorization explicitly maintainer-scoped and
  visibility-bound, with default-private destination and protected publication.

- Guarded local OMP/ACP coding sessions with command approvals, inspectable
  file/hunk review, conversation-only history, context and compaction.
- Add explicitly confirmed, connection-only YOLO command permissions. Auto-approve
  shell syntax and ordinary destructive project operations while retaining literal
  user deny/ask rules and a small recognizable machine-destruction denylist.
  Retire late permission dialogs after reset or a newer picker; keep independent
  file/web/browser consent, Stop and process ownership unchanged. This is not an
  OS sandbox, a complete destructive-action detector or Autopilot continuation.
- Replace changed-file comparison tabs with a Linewise-owned full-file inline review
  editor and floating hunk Keep/Undo controls, without diff or CodeLens setting
  overrides. Preserve exact accepted baselines, line endings and stale-owner refusal.
- Fix repository exploration: allow in-workspace directory listings and ordinary
  nullable/default bash inputs without bypassing host approval or deadlines.
- Admit nested files, arbitrary read extensions and native line selectors; request
  host approval for outside files/directories while retaining mutation restrictions.
- Bind opaque provider tool IDs through hashed permit filenames, and publish the
  native edit input as JSON Schema so real models can supply it.
- Add explicitly enabled, bounded real-model conversation and outside-read tests;
  keep deterministic/native release gates free of inference requests.
- Remove implicit approval and execution deadlines. Positive foreground timeouts
  remain an explicit post-consent option; Stop, output/process limits and cleanup remain.
  Add explicit prompt-owned preview job controls, host-Node JavaScript/Playwright
  execution, truthful capability instructions and real screenshot/interaction tests.
- Add bounded read-only workspace discovery, diagnostics, symbols, definitions and
  references through public VS Code APIs, with private/outside filtering and Stop.
- Add bounded case-aware literal search including unsaved text, explicit partial
  scan metadata, and native user questions with choices, free text, dismissal and Stop.
- Exercise actual native question controls alongside the existing approval matrix;
  add a six-turn real-model question/search/cancellation workflow without provider mocks.
- Document Local Chat capabilities, evidence levels and the bounded parity program.
  Add a six-turn actual-provider editor/repair/check/Discard workflow, broader browser
  interaction checks and script-safe, thought-free, read-only test-chat replay.
- Private storage inspection, explicit retention/export/deletion and bounded
  recovery with the documented local deterministic/native acceptance matrix.
- Manual candidate and prerelease automation with exact-package checksums,
  maintainer-attested native acceptance and separate read-only/write-enabled jobs.
- Requires trusted local single-root Linux x64, VS Code 1.146.0 and separately
  installed/authenticated OMP 18.21.0. Remote-SSH, multi-root lifecycle, other
  platforms/providers and untrusted/virtual workspaces are not release-supported.
- The earlier development-only picomatch advisory was withdrawn upstream; fresh
  full and production audits are clean. The audit remains required, with no
  waiver or Marketplace publication included.
- Install/update manually from the verified VSIX. No previous validated release
  exists yet, so rollback is unavailable for this first cut. Package rollback
  never restores workspace files, memory or external effects.
