import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureTestDisplay } from './test-display.mjs';
import { validateMaintainer } from './release-run.mjs';
import { OMP_TESTED_VERSION, VSCODE_TESTED_VERSION } from './version-policy.mjs';

export const PREFLIGHT_TIMEOUT_MS = 60_000;
export const GUI_CANARY_MS = 4_000;
export const PREFLIGHT_RECORD = path.resolve('reports/release/preflight.json');

export function preflightArguments(args) {
  const options = { owner: true };
  for (const arg of args) {
    if (arg === '--no-owner') options.owner = false;
    else throw new Error(`Unknown release preflight argument: ${arg}`);
  }
  return options;
}

// `/usr/share/code/bin/code` is a CLI launcher that detaches from the GUI.
// Native drivers must launch the sibling Electron binary directly.
export function guiExecutable(vscode) {
  const resolved = path.resolve(vscode);
  return path.basename(path.dirname(resolved)) === 'bin'
    ? path.join(path.dirname(path.dirname(resolved)), 'code')
    : resolved;
}

// The GUI binary does not implement `--version`; the CLI launcher does.
export function cliExecutable(vscode) {
  const resolved = path.resolve(vscode);
  if (path.basename(path.dirname(resolved)) === 'bin') return resolved;
  const wrapper = path.join(path.dirname(resolved), 'bin', 'code');
  return existsSync(wrapper) ? wrapper : resolved;
}

function output(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-4).join('\n');
}

export function run(file, args, { timeout = 15_000, env = process.env } = {}) {
  const result = spawnSync(file, args, {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout,
    env: { ...env, ELECTRON_RUN_AS_NODE: undefined },
  });
  assert.equal(
    result.error,
    undefined,
    `Release preflight failed to run ${file} ${args.join(' ')}: ${result.error?.message}`,
  );
  assert.equal(
    result.status,
    0,
    `Release preflight command failed (${result.signal ?? result.status}): ${file} ${args.join(' ')}\n${output(result)}`,
  );
  return result.stdout.trim();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killGroup(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

export async function guiCanary(vscode, env = process.env) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-preflight-'));
  const workspace = path.join(directory, 'workspace');
  const userData = path.join(directory, 'user-data');
  const extensions = path.join(directory, 'extensions');
  await mkdir(workspace);
  await mkdir(userData);
  await mkdir(extensions);
  const child = spawn(
    guiExecutable(vscode),
    [
      workspace,
      '--new-window',
      '--no-sandbox',
      '--disable-gpu',
      '--password-store=basic',
      '--disable-extensions',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      '--user-data-dir',
      userData,
      '--shared-data-dir',
      path.join(directory, 'shared-data'),
      '--extensions-dir',
      extensions,
    ],
    {
      detached: true,
      stdio: 'ignore',
      env: { ...env, ELECTRON_RUN_AS_NODE: undefined },
    },
  );
  const exited = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  try {
    const early = await Promise.race([exited, delay(GUI_CANARY_MS).then(() => undefined)]);
    assert.equal(
      early,
      undefined,
      `VS Code GUI exited during the preflight (${early?.signal ?? early?.code}); use the Electron binary, not bin/code`,
    );
  } finally {
    killGroup(child, 'SIGTERM');
    await Promise.race([exited, delay(1_000)]);
    killGroup(child, 'SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
}

export function preflightRecord(checks) {
  const record = {
    schema: 1,
    at: new Date().toISOString(),
    durationMs: checks.durationMs,
    node: process.version,
    platform: checks.platform,
    arch: checks.arch,
    vscode: { executable: checks.vscode, version: checks.vscodeVersion, gui: checks.gui },
    omp: { executable: checks.omp, version: checks.ompVersion },
    owner: checks.owner ?? null,
  };
  assert.equal(record.platform, 'linux');
  assert.equal(record.arch, 'x64');
  assert.equal(record.vscode.version, VSCODE_TESTED_VERSION);
  assert.equal(record.omp.version, `omp/${OMP_TESTED_VERSION}`);
  return record;
}

async function main() {
  const options = preflightArguments(process.argv.slice(2));
  const started = Date.now();
  await ensureTestDisplay();
  const vscode = process.env.VSCODE_EXECUTABLE || '/usr/share/code/bin/code';
  const omp = process.env.OMP_EXECUTABLE || 'omp';
  const owner = options.owner ? run('gh', ['api', 'user', '--jq', '.login']) : undefined;
  if (owner) validateMaintainer(owner);
  const vscodeVersion = run(cliExecutable(vscode), ['--version']).split('\n')[0];
  assert.equal(
    vscodeVersion,
    VSCODE_TESTED_VERSION,
    `VS Code ${vscodeVersion} is installed; release requires ${VSCODE_TESTED_VERSION}`,
  );
  const ompVersion = run(omp, ['--version']);
  assert.equal(
    ompVersion,
    `omp/${OMP_TESTED_VERSION}`,
    `OMP ${ompVersion} is installed; release requires omp/${OMP_TESTED_VERSION}`,
  );
  await guiCanary(vscode);
  const record = preflightRecord({
    durationMs: Date.now() - started,
    platform: process.platform,
    arch: process.arch,
    vscode,
    gui: guiExecutable(vscode),
    vscodeVersion,
    omp,
    ompVersion,
    owner,
  });
  await mkdir(path.dirname(PREFLIGHT_RECORD), { recursive: true });
  await writeFile(PREFLIGHT_RECORD, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  console.log(
    `Release preflight ok in ${(record.durationMs / 1000).toFixed(1)}s (${PREFLIGHT_RECORD})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
