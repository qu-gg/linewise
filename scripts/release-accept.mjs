import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureTestDisplay } from './test-display.mjs';
import { profile, validateAcceptance, verifyDirectory } from './release.mjs';
import { validateMaintainer } from './release-run.mjs';
import { PREFLIGHT_RECORD } from './release-preflight.mjs';
import { OMP_TESTED_VERSION, VSCODE_TESTED_VERSION } from './version-policy.mjs';

export const RESUMABLE_PHASES = ['audit', 'deterministic', 'native', 'packaged'];

export function parsePhases(value) {
  const names = value === 'all' ? [...RESUMABLE_PHASES] : value.split(',').filter(Boolean);
  assert.ok(names.length > 0, 'Select at least one release acceptance phase');
  assert.deepEqual(names, [...new Set(names)], 'Release acceptance phases must be unique');
  for (const name of names)
    assert.ok(RESUMABLE_PHASES.includes(name), `Unknown release acceptance phase: ${name}`);
  return names;
}

export function phasePlan(phases) {
  return RESUMABLE_PHASES.filter((name) => phases.includes(name));
}

function inside(directory, file) {
  return path.resolve(file).startsWith(`${path.resolve(directory)}${path.sep}`);
}

export function acceptanceArguments(args) {
  const [directory, output, manual, rollback, ...rest] = args;
  assert.ok(
    directory && output,
    'Usage: release:accept -- CANDIDATE_DIRECTORY OUTPUT_JSON --manual-smoke-passed --rollback=passed|unavailable-first-release [--resume] [--phases=all|audit,deterministic,native,packaged]',
  );
  assert.equal(manual, '--manual-smoke-passed');
  assert.ok(['--rollback=passed', '--rollback=unavailable-first-release'].includes(rollback));
  assert.ok(!inside(directory, output), 'Keep acceptance outside the candidate directory');
  let resume = false;
  let phases = [...RESUMABLE_PHASES];
  let evidence;
  for (const arg of rest) {
    if (arg === '--resume') resume = true;
    else if (arg.startsWith('--phases='))
      phases = phasePlan(parsePhases(arg.slice('--phases='.length)));
    else if (arg.startsWith('--evidence=')) evidence = arg.slice('--evidence='.length);
    else throw new Error(`Unknown release acceptance argument: ${arg}`);
  }
  evidence ??= `${output}.evidence.json`;
  assert.ok(
    !inside(directory, evidence),
    'Keep acceptance evidence outside the candidate directory',
  );
  return {
    directory,
    output,
    rollback: rollback.slice('--rollback='.length),
    resume,
    phases,
    evidence,
  };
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

function execute(command, args, env = process.env, timeoutMs) {
  const result = spawnSync(command, args, {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    timeout: Math.min(timeoutMs ?? remainingTimeout(), remainingTimeout()),
    killSignal: 'SIGTERM',
  });
  assert.equal(result.error, undefined, `Release acceptance command failed: ${command}`);
  assert.equal(
    result.status,
    0,
    `Release acceptance command failed (${result.signal ?? result.status}): ${command}\n${`${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n').slice(-4).join('\n')}`,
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

function freshEvidence(expected) {
  return { ...expected, phases: {} };
}

export function evidenceMatches(evidence, expected) {
  return (
    evidence?.schema === 1 &&
    evidence.commit === expected.commit &&
    evidence.sha256 === expected.sha256 &&
    evidence.profile === expected.profile &&
    evidence.platform === expected.platform &&
    evidence.arch === expected.arch
  );
}

export function validateEvidence(evidence) {
  assert.equal(evidence.schema, 1);
  assert.match(evidence.commit, /^[a-f0-9]{40}$/);
  assert.match(evidence.sha256, /^[a-f0-9]{64}$/);
  assert.equal(evidence.profile, profile);
  assert.equal(evidence.platform, 'linux');
  assert.equal(evidence.arch, 'x64');
  assert.ok(evidence.phases && typeof evidence.phases === 'object');
  for (const [name, phase] of Object.entries(evidence.phases)) {
    assert.ok(RESUMABLE_PHASES.includes(name), `Unknown recorded phase: ${name}`);
    assert.equal(phase.status, 'passed', `Recorded phase is not passed: ${name}`);
    assert.ok(Number.isFinite(phase.durationMs) && phase.durationMs >= 0);
  }
  return evidence;
}

export async function readEvidence(file, expected) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return freshEvidence(expected);
    throw error;
  }
  const evidence = JSON.parse(text);
  if (!evidenceMatches(evidence, expected)) {
    console.log(`Release acceptance: stale evidence at ${file} ignored`);
    return freshEvidence(expected);
  }
  return validateEvidence(evidence);
}

export async function writeEvidence(file, evidence) {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

async function runPhase(phase, options, candidate) {
  if (phase === 'audit') {
    console.log('Release acceptance: audit production dependencies');
    execute('npm', ['audit', '--omit=dev', '--audit-level=moderate']);
    return;
  }
  if (phase === 'deterministic') {
    console.log('Release acceptance: deterministic gates');
    await nodeGate(['scripts/quality.mjs', 'check']);
    return;
  }
  if (phase === 'native') {
    console.log('Release acceptance: native gates');
    await nodeGate(['scripts/quality.mjs', 'native']);
    return;
  }
  console.log('Release acceptance: exact-VSIX native check');
  await nodeGate(['scripts/test-extension.mjs'], {
    ...process.env,
    VS_OMP_VSIX: path.resolve(options.directory, candidate.package.file),
  });
}

async function main() {
  deadline = Date.now() + RELEASE_TIMEOUT_MS;
  const options = acceptanceArguments(process.argv.slice(2));
  assert.equal(process.platform, 'linux');
  assert.equal(process.arch, 'x64');
  const commit = cleanCommit();
  const candidate = await verifyDirectory(options.directory, commit);
  const expected = {
    schema: 1,
    commit,
    sha256: candidate.package.sha256,
    profile,
    platform: process.platform,
    arch: process.arch,
  };
  await ensureTestDisplay();
  // Owner identity fails in seconds here instead of after the slow gates.
  const owner = execute('gh', ['api', 'user', '--jq', '.login'], process.env, 15_000);
  validateMaintainer(owner);
  console.log('Release acceptance: preflight');
  await nodeGate(['scripts/release-preflight.mjs', '--no-owner']);
  const preflight = JSON.parse(await readFile(PREFLIGHT_RECORD, 'utf8'));
  const versions = validateRuntimeVersions(preflight.vscode.version, preflight.omp.version);
  const evidence = options.resume
    ? await readEvidence(options.evidence, expected)
    : freshEvidence(expected);
  for (const phase of options.phases) {
    if (options.resume && evidence.phases[phase]?.status === 'passed') {
      console.log(`Release acceptance: ${phase} (resumed)`);
      continue;
    }
    const started = Date.now();
    await runPhase(phase, options, candidate);
    evidence.phases[phase] = { status: 'passed', durationMs: Date.now() - started };
    await writeEvidence(options.evidence, evidence);
  }
  console.log('Release acceptance: recheck committed bytes');
  assert.equal(cleanCommit(), commit);
  await verifyDirectory(options.directory, commit);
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
