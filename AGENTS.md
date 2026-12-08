# Agent Notes

## Runtime

This repository requires Node **24.11+**. Agent-owned shell commands in Linewise use the VS Code host runtime when `omp.shell.nodeRuntime` is `auto` and the workspace declares Node 24 through `.nvmrc`, `.node-version`, or `package.json` engines. Check with `node -v` before running quality gates.

If a command still runs an older Node, set `omp.shell.nodeRuntime` to `host` (machine scope) or run the host runtime explicitly:

```sh
ELECTRON_RUN_AS_NODE=1 "$LINEWISE_NODE" scripts/quality.mjs check
```

The setting affects agent command tools only; the user's integrated terminal is unchanged.

## Bounded Commands

Never pipe `npm`, `node --test`, or `scripts/quality.mjs` output into `head`, `tail`, or `grep` from an agent shell. Terminal fixtures under `src/test` deliberately spawn detached children that inherit stdio; a pipe reader can wait forever for EOF after the runner exits, and agent commands have no default deadline. Redirect output to a file and read it, or use the bounded runner:

```sh
node scripts/bounded-run.mjs --timeout 180 -- npm run check
node scripts/bounded-run.mjs --timeout 60 -- node --test dist/test/extension.test.js
```

The runner captures child output in a private temp file, kills the child process group at the deadline, then prints a bounded tail. Use it for builds, quality gates, test runs, and any command that spawns terminals, servers, or child processes.

## Reading Ranges

Use a whole-file read for small files. If the `read` tool rejects a `path:line` selector, do not retry the same selector. Use a bounded shell fallback or the `editor` tool instead:

```sh
sed -n '3,173p' src/model-routes.ts
nl -ba src/model-routes.ts | sed -n '56,90p'
```

The `read` tool accepts local regular files and directories, not URLs or internal URIs.

## Review Recovery

If an edit reports `Native edit preimage is stale`, read the current file once and retry. External formatter, user, or command edits are rebased into the pending review from the recorded baseline; the next agent edit uses current disk after the fresh read. Moves, unreadable files, and incomplete journal operations remain explicit conflicts.

For release-ready evidence, run **Linewise: Prepare Pull Request**. It requires a clean branch that is not behind `origin/main`, runs the repository `check`/`verify`/`test` script with the host runtime, and copies a verification-backed PR body without creating or pushing the pull request.
