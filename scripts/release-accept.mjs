import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { profile, validateAcceptance, verifyDirectory } from './release.mjs';
import { validateMaintainer } from './release-run.mjs';
import { OMP_TESTED_VERSION, VSCODE_TESTED_VERSION } from './version-policy.mjs';

export function acceptanceArguments(args) {
  const [directory, output, manual, rollback] = args;
  assert.ok(
    directory && output,
    'Usage: release:accept -- CANDIDATE_DIRECTORY OUTPUT_JSON --manual-smoke-passed --rollback=passed|unavailable-first-release',
  );
  assert.equal(args.length, 4);
  assert.equal(manual, '--manual-smoke-passed');
  assert.ok(['--rollback=passed', '--rollback=unavailable-first-release'].includes(rollback));
  assert.ok(
    !path.resolve(output).startsWith(`${path.resolve(directory)}${path.sep}`),
    'Keep acceptance outside the candidate directory',
  );
  return { directory, output, rollback: rollback.slice('--rollback='.length) };
}

export function validateRuntimeVersions(vscode, omp) {
  assert.equal(vscode, VSCODE_TESTED_VERSION);
  assert.equal(omp, `omp/${OMP_TESTED_VERSION}`);
  return { vscode, omp: OMP_TESTED_VERSION };
}

const RELEASE_TIMEOUT_MS = Number(process.env.VS_OMP_RELEASE_TIMEOUT_MS ?? 30 * 60_000);
assert.ok(
  Number.isFinite(RELEASE_TIMEOUT_MS) && RELEASE_TIMEOUT_MS > 0,
  'VS_OMP_RELEASE_TIMEOUT_MS must be a positive number of milliseconds',
);
let deadline;

function remainingTimeout() {
  const remaining = deadline - Date.now();
  assert.ok(remaining > 0, 'Release acceptance timed out; no attestation written');
  return remaining;
}

function execute(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 32 * 1024 * 1024,
    timeout: remainingTimeout(),
    killSignal: 'SIGTERM',
  });
  assert.equal(result.error, undefined, `Release acceptance command failed: ${command}`);
  assert.equal(
    result.status,
    0,
    `Release acceptance command failed (${result.signal ?? result.status}): ${command}`,
  );
  return result.stdout.trim();
}

export async function nodeGate(args, env = process.env, timeoutMs = remainingTimeout()) {
  const step = args.join(' ');
  const started = Date.now();
  console.log(`▶ ${step}`);
  const child = spawn(process.execPath, args, {
    env,
    stdio: 'inherit',
    detached: true,
  });
  let timedOut = false;
  let force;
  const terminate = (signal) => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') console.error(`Failed to stop gate: ${error.message}`);
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    terminate('SIGTERM');
    force = setTimeout(() => terminate('SIGKILL'), 5000);
    force.unref();
  }, timeoutMs);
  timer.unref();
  let outcome;
  try {
    outcome = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
  } finally {
    clearTimeout(timer);
    if (force) clearTimeout(force);
  }
  assert.ok(
    !timedOut,
    `Release acceptance gate timed out after ${timeoutMs / 1000}s; no attestation written`,
  );
  assert.equal(
    outcome.code,
    0,
    `Release acceptance gate failed (${outcome.signal ?? outcome.code}); no attestation written`,
  );
  console.log(`✓ ${step} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

function cleanCommit() {
  assert.equal(
    execute('git', ['status', '--porcelain=v1']),
    '',
    'Accept only a clean committed checkout',
  );
  return execute('git', ['rev-parse', 'HEAD']);
}

async function main() {
  deadline = Date.now() + RELEASE_TIMEOUT_MS;
  const options = acceptanceArguments(process.argv.slice(2));
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  const commit = cleanCommit();
  const candidate = await verifyDirectory(options.directory, commit);
  const vscode = process.env.VSCODE_EXECUTABLE || '/usr/share/code/bin/code';
  const vscodeVersion = execute(vscode, ['--version'], {
    ...process.env,
    ELECTRON_RUN_AS_NODE: undefined,
  }).split('\n')[0];
  const versions = validateRuntimeVersions(
    vscodeVersion,
    execute(process.env.OMP_EXECUTABLE || 'omp', ['--version']),
  );
  console.log('Release acceptance: audit production dependencies');
  execute('npm', ['audit', '--omit=dev', '--audit-level=moderate']);
  console.log('Release acceptance: deterministic and native gates');
  await nodeGate(['scripts/quality.mjs', 'release']);
  console.log('Release acceptance: exact-VSIX native check');
  await nodeGate(['scripts/test-extension.mjs'], {
    ...process.env,
    VS_OMP_VSIX: path.resolve(options.directory, candidate.package.file),
  });
  console.log('Release acceptance: recheck committed bytes');
  assert.equal(cleanCommit(), commit);
  await verifyDirectory(options.directory, commit);
  const owner = execute('gh', ['api', 'user', '--jq', '.login']);
  validateMaintainer(owner);
  const acceptance = {
    schema: 1,
    commit,
    sha256: candidate.package.sha256,
    profile,
    platform: process.platform,
    arch: process.arch,
    omp: versions.omp,
    vscode: versions.vscode,
    owner,
    native: true,
    packaged: true,
    manualSmoke: true,
    scopeExclusionsAcknowledged: true,
    rollback: options.rollback,
  };
  validateAcceptance(acceptance, candidate);
  await writeFile(options.output, `${JSON.stringify(acceptance, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(`Local acceptance recorded: ${options.output}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
