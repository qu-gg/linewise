import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { profile } from '../scripts/release.mjs';
import {
  RESUMABLE_PHASES,
  acceptanceArguments,
  evidenceMatches,
  parsePhases,
  phasePlan,
  validateEvidence,
} from '../scripts/release-accept.mjs';
import { cliExecutable, guiExecutable, preflightRecord } from '../scripts/release-preflight.mjs';
import { packageArguments, packageEnvironment } from '../scripts/package.mjs';
import {
  evidencePaths,
  isRetryableFailure,
  retryAttempts,
  retryDecision,
} from '../scripts/native-retry.mjs';
import { OMP_TESTED_VERSION, VSCODE_TESTED_VERSION } from '../scripts/version-policy.mjs';

const commit = 'a'.repeat(40);

test('release acceptance phases are explicit, ordered and resumable', () => {
  const defaults = acceptanceArguments([
    'reports/candidate',
    'reports/acceptance.json',
    '--manual-smoke-passed',
    '--rollback=passed',
  ]);
  assert.deepEqual(defaults.phases, RESUMABLE_PHASES);
  assert.equal(defaults.resume, false);
  assert.equal(defaults.evidence, 'reports/acceptance.json.evidence.json');
  const selected = acceptanceArguments([
    'reports/candidate',
    'reports/acceptance.json',
    '--manual-smoke-passed',
    '--rollback=passed',
    '--resume',
    '--phases=packaged,audit',
    '--evidence=reports/acceptance.json.phases.json',
  ]);
  assert.equal(selected.resume, true);
  assert.deepEqual(selected.phases, ['audit', 'packaged']);
  assert.equal(selected.evidence, 'reports/acceptance.json.phases.json');
  assert.throws(() => parsePhases('native,native'));
  assert.throws(() => parsePhases('unknown'));
  assert.throws(() =>
    acceptanceArguments([
      'reports/candidate',
      'reports/acceptance.json',
      '--manual-smoke-passed',
      '--rollback=passed',
      '--evidence=reports/candidate/evidence.json',
    ]),
  );
  assert.deepEqual(phasePlan(['packaged', 'audit']), ['audit', 'packaged']);
});

test('release acceptance evidence is bound to the exact candidate', () => {
  const expected = {
    schema: 1,
    commit,
    sha256: 'b'.repeat(64),
    profile,
    platform: 'linux',
    arch: 'x64',
  };
  assert.equal(evidenceMatches({ ...expected, phases: {} }, expected), true);
  assert.equal(
    evidenceMatches({ ...expected, commit: 'c'.repeat(40), phases: {} }, expected),
    false,
  );
  assert.equal(
    evidenceMatches({ ...expected, sha256: 'd'.repeat(64), phases: {} }, expected),
    false,
  );
  validateEvidence({ ...expected, phases: { native: { status: 'passed', durationMs: 12 } } });
  assert.throws(() =>
    validateEvidence({ ...expected, phases: { native: { status: 'failed', durationMs: 12 } } }),
  );
  assert.throws(() => validateEvidence({ ...expected, phases: { unknown: { status: 'passed' } } }));
});

test('VS Code runtime separates the CLI launcher from the GUI binary', async (context) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-vscode-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'code'), 'gui');
  await mkdir(path.join(directory, 'bin'));
  await writeFile(path.join(directory, 'bin', 'code'), 'cli');
  assert.equal(guiExecutable(path.join(directory, 'bin', 'code')), path.join(directory, 'code'));
  assert.equal(guiExecutable(path.join(directory, 'code')), path.join(directory, 'code'));
  assert.equal(
    cliExecutable(path.join(directory, 'bin', 'code')),
    path.join(directory, 'bin', 'code'),
  );
  assert.equal(cliExecutable(path.join(directory, 'code')), path.join(directory, 'bin', 'code'));
});

test('package metadata is reproducible', () => {
  assert.deepEqual(packageArguments(['--target', 'linux-x64']), [
    'package',
    '--no-dependencies',
    '--target',
    'linux-x64',
  ]);
  assert.equal(packageEnvironment({ SOURCE_DATE_EPOCH: '1' }).SOURCE_DATE_EPOCH, '315532800');
  assert.equal(packageEnvironment({}).SOURCE_DATE_EPOCH, '315532800');
});

test('native driver retries are bounded to timeout-class failures', () => {
  assert.equal(isRetryableFailure('TimeoutError: page.waitForFunction exceeded'), true);
  assert.equal(isRetryableFailure('Native UI signal missing: ready.json'), true);
  assert.equal(isRetryableFailure('AssertionError: expected 1 to equal 2'), false);
  assert.equal(isRetryableFailure('Error: Production terminal fixture deadline.'), true);
  assert.equal(isRetryableFailure('Timeout 15000ms exceeded'), true);
  assert.equal(isRetryableFailure('locator.click: Frame was detached'), true);
  assert.equal(retryAttempts('scripts/test-extension.mjs'), 4);
  assert.equal(
    retryDecision({
      script: 'scripts/terminal-lifecycle.mjs',
      attempt: 1,
      code: 1,
      text: 'TimeoutError',
    }),
    'retry',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/terminal-lifecycle.mjs',
      attempt: 2,
      code: 1,
      text: 'TimeoutError',
    }),
    'failed',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/test-extension.mjs',
      attempt: 1,
      code: 1,
      text: 'TimeoutError',
    }),
    'retry',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/test-extension.mjs',
      attempt: 2,
      code: 1,
      text: 'TimeoutError',
    }),
    'retry',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/test-extension.mjs',
      attempt: 3,
      code: 1,
      text: 'TimeoutError',
    }),
    'retry',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/test-extension.mjs',
      attempt: 4,
      code: 1,
      text: 'TimeoutError',
    }),
    'failed',
  );
  assert.equal(
    retryDecision({
      script: 'scripts/test-extension.mjs',
      attempt: 1,
      code: 1,
      text: 'Native UI signal missing: ready.json',
    }),
    'retry',
  );
  assert.deepEqual(
    evidencePaths(
      'Retained failed sensitive terminal fixture without input screenshots: /tmp/one\nNative driver evidence: /tmp/one\nOther: /tmp/two',
    ),
    ['/tmp/one'],
  );
});

test('release preflight record binds the pinned runtimes', () => {
  const checks = {
    durationMs: 5,
    platform: 'linux',
    arch: 'x64',
    vscode: '/opt/vscode/bin/code',
    gui: '/opt/vscode/code',
    vscodeVersion: VSCODE_TESTED_VERSION,
    omp: '/opt/omp',
    ompVersion: `omp/${OMP_TESTED_VERSION}`,
    owner: 'qu-gg',
  };
  const record = preflightRecord(checks);
  assert.equal(record.vscode.version, VSCODE_TESTED_VERSION);
  assert.equal(record.omp.version, `omp/${OMP_TESTED_VERSION}`);
  assert.equal(record.owner, 'qu-gg');
  assert.equal(preflightRecord({ ...checks, owner: undefined }).owner, null);
  assert.throws(() => preflightRecord({ ...checks, vscodeVersion: '1.147.1' }));
  assert.throws(() => preflightRecord({ ...checks, ompVersion: 'omp/19.2.0' }));
});
