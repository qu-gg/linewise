# Linewise And Local

Linewise aims for a familiar IDE workflow with an independently maintained agent loop and selective review. These screenshots compare presentation, not model quality or complete functional parity. They were captured from real VS Code workbenches, not painted mockups.

The shared synthetic task is: **Change Header: and Footer: to uppercase in review-sample.ts.** No private project, account, credentials, or real model generation was used.

## Matched Transcript Views

The Local reference uses VS Code 1.146.0 and OMP 18.21.0; the current Linewise capture uses VS Code 1.148.0 and OMP 19.2.1. Both use Linux x64, the Dark 2026 theme, zoom 0, and a maximized secondary sidebar at 600 x 900 pixels. The captures use independent synthetic fixtures for the same review task; the Linewise answer and changed-file summary are not byte-identical to the Local recorded table, and available controls intentionally differ.

### Linewise

![Current Linewise transcript with Start Over, completed status, changed-file summary, and answer actions](images/linewise-chat.png)

A guarded scripted OMP provider runs the fixture. The fixture really changes the disposable file through Linewise's file-tool/review path. The displayed model name is fixture presentation, not a claim that that model generated this reply. The current transcript shows Start Over, completed status and diff stats, retry/copy/fork answer actions, and review controls for the actual pending changes. Retry rewinds the last completed response in place and keeps the active command-permission mode; it does not fork or reset permissions.

### Animated Flow

The README flow GIF is eight unaltered native frames captured by `npm run capture:readme-gif` through the same guarded fixture path, then encoded with local `ffmpeg`; the last frame is also the static poster. Frame hashes, the exact task, VS Code/ffmpeg versions, and zero real inference requests are recorded in [the flow manifest](images/linewise-flow.json).

### VS Code Local Reference

![Native Local recorded transcript with a before and proposed table](images/local-recorded-chat.png)

The native Local workbench uses a recorded-only participant and model that refuses generation. Its table and tool record are synthetic transcript content; it does not edit a file or demonstrate Local's native edit-review controls. This is a visual transcript reference, not authenticated Local agent execution, performance evidence, or an editing-parity test.

## Matched Transcript Render Pair

These two native fixture captures use VS Code 1.147.0, OMP 19.2.1, Dark 2026, zoom 0, and a 1440 x 900 workbench. Both show the same synthetic two-turn chat and the same surrounding workbench; only the transcript presentation changed. The before capture is `release/v0.1.7` at `19925d4` (before #29); the after capture is the current Local-parity transcript with retry and the final composer pass. The test-run file panel remains visible; no UI was painted, cropped, or composited.

### Before #29

![Pre-#29 Linewise transcript with separate turns and no persistent speaker or answer actions](images/transcript-before.png)

The older transcript separates turns with spacing and a small completed-step line; it has no persistent speaker identity or answer action row.

### Current

![Current Linewise transcript with completed status, diff stats, Start Over, and retry/copy answer actions](images/transcript-after.png)

The current transcript follows Local more closely: per-message role labels are removed, completed status and diff stats remain scannable, Start Over is available above populated transcripts, and the latest answer exposes Retry, Copy, and the Linewise fork action. Retry replaces the last completed response in the same session and preserves the active command-permission mode. The deterministic [transcript UI tests](../src/test/webview-transcript-ui.test.ts) cover the tool, running, failed, collapsed/expanded, focus, scroll, selection, disclosure, retry, permission, and batching states beyond this matched pair.

## Selective Hunk Review

The editor views use 1440 x 960 pixels with the same theme and zoom. The primary sidebar is hidden and chat occupies about 640 pixels, leaving room to read both the file and conversation. Linewise's custom review editor is read-only; floating controls decide individual pending hunks rather than arbitrary individual lines.

### Two Pending Hunks

![Header and Footer changes awaiting review](images/linewise-review.png)

Both labels have been changed on disk. The review shows the original and proposed text in the full-file context.

### Keep Header

![Accepted Header change with only Footer still pending](images/linewise-kept-header.png)

Keeping the first hunk advances its accepted baseline. The Footer change remains pending, with its own Keep/Undo controls.

### Undo Footer

![Ordinary editor with HEADER retained and Footer restored](images/linewise-final.png)

Undo restores `Footer:` without losing the accepted `HEADER:` edit. The pending review closes, and the ordinary editor shows the final file. The capture checked exact final bytes and unchanged provider context during review controls; those controls did not request another generation.

## Beyond Review

The [README workflow gallery](../README.md#a-familiar-agent-workflow) also shows session management, explicit file attachments, and in-chat questions. Context and question views use 1000 x 800 pixels; session views use 1000 x 660 pixels with the chat sidebar maximized. These are native controls with synthetic records and a guarded scripted provider, not painted mockups.

The feature capture verified submitted attachment snapshots, all three question answers, and session search and archive/restore. A separate native acceptance run confirmed that the inline permission menu enables and then restores Allow All and YOLO while preserving ask exceptions. Unrelated workflows in the capability matrix remain separately governed. Review and feature checks have separate evidence scopes; no complete Local parity or new release acceptance is implied.

## Provenance And Limits

The original eight PNGs and the matched transcript pair are unaltered Playwright screenshots of disposable native extension-development workbenches. There is no cropping, compositing, pixel replacement, or metadata redaction. Routine notifications were dismissed or disabled in those documentation profiles; synthetic handshake files were hidden from Explorer. The normal profile and native notification/privacy tests were not changed.

The images contain only PNG image chunks, with no text or EXIF metadata. Their dimensions, SHA-256 hashes, capture environment, and evidence level are recorded in [the image ledger](images/provenance.json) and checked by `npm run check:public`; the flow GIF and its poster frame are recorded in [the flow manifest](images/linewise-flow.json). Project-written fixture code/text is MIT licensed; visible upstream workbench/interface elements retain their respective rights and do not imply endorsement. See [attribution](../ATTRIBUTION.md).

These captures demonstrate the current review flow, transcript layout, and the named feature controls. They do not certify other platforms, narrow/mobile extension layouts, accessibility, provider compatibility, Local editing equivalence, or release acceptance. The [capability matrix](../PARITY.md) and [release policy](../RELEASE.md) remain authoritative about supported scope.
