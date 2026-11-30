import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { profile } from '../scripts/release.mjs';
import { OMP_TESTED_VERSION, VSCODE_TESTED_VERSION } from '../scripts/version-policy.mjs';
import {
  promotionArguments,
  publishedEvidence,
  recordPromotion,
  validateLatest,
  validatePromotion,
} from '../scripts/release-promote.mjs';

const commit = 'a'.repeat(40);
const vsix = Buffer.from('published release fixture');
const sha256 = createHash('sha256').update(vsix).digest('hex');
const file = 'vs-omp-0.1.0-linux-x64.vsix';
const candidate = {
  schema: 1,
  commit,
  version: '0.1.0',
  tag: 'v0.1.0',
  profile,
  target: 'linux-x64',
  package: { file, sha256, size: vsix.length },
};
const acceptance = {
  schema: 1,
  commit,
  sha256,
  profile,
  platform: 'linux',
  arch: 'x64',
  omp: OMP_TESTED_VERSION,
  vscode: VSCODE_TESTED_VERSION,
  owner: 'qu-gg',
  native: true,
  packaged: true,
  manualSmoke: true,
  scopeExclusionsAcknowledged: true,
  rollback: 'passed',
};
const published = { candidate, acceptance, sha256 };
const release = {
  id: 7,
  tag_name: 'v0.1.0',
  draft: false,
  prerelease: true,
  target_commitish: commit,
};
const promotion = {
  schema: 1,
  tag: 'v0.1.0',
  commit,
  sha256,
  owner: 'qu-gg',
  publishedInstall: true,
  postPublishSmoke: true,
};

async function publishedDirectory(context) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'omp-promotion-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const files = {
    [file]: vsix,
    SHA256SUMS: `${sha256}  ${file}\n`,
    'release-candidate.json': `${JSON.stringify(candidate)}\n`,
    'release-notes.md': '# Linewise v0.1.0\n',
    'release-acceptance.json': `${JSON.stringify(acceptance)}\n`,
  };
  for (const [name, content] of Object.entries(files))
    await writeFile(path.join(directory, name), content);
  return directory;
}

test('published installation records stay outside the published directory', () => {
  assert.deepEqual(
    promotionArguments([
      'reports/published',
      'reports/promotion.json',
      '--published-install-smoke-passed',
    ]),
    { directory: 'reports/published', output: 'reports/promotion.json' },
  );
  assert.throws(() => promotionArguments(['reports/published', 'reports/promotion.json']));
  assert.throws(() =>
    promotionArguments([
      'reports/published',
      'reports/published/promotion.json',
      '--published-install-smoke-passed',
    ]),
  );
  assert.throws(() =>
    promotionArguments(['reports/published', 'reports/promotion.json', '--unverified']),
  );
});

test('promotion requires the exact downloaded published assets and checksum', async (context) => {
  const directory = await publishedDirectory(context);
  assert.deepEqual(await publishedEvidence(directory), published);
  const promotionFile = path.join(path.dirname(directory), `${path.basename(directory)}.json`);
  assert.deepEqual(await recordPromotion(directory, promotionFile), promotion);
  assert.deepEqual(JSON.parse(await readFile(promotionFile, 'utf8')), promotion);
  await assert.rejects(recordPromotion(directory, promotionFile), { code: 'EEXIST' });
  await writeFile(path.join(directory, 'SHA256SUMS'), 'wrong checksum\n');
  await assert.rejects(publishedEvidence(directory));
  await writeFile(path.join(directory, 'SHA256SUMS'), `${sha256}  ${file}\n`);
  await writeFile(path.join(directory, 'extra.txt'), 'unexpected');
  await assert.rejects(publishedEvidence(directory), /Unexpected published release assets/);
});

test('promotion rejects incomplete, mismatched or already-stable evidence', () => {
  assert.deepEqual(validatePromotion(promotion, published, release, commit), {
    tag: 'v0.1.0',
    id: 7,
    prerelease: false,
    latest: true,
  });
  for (const changed of [
    { tag: 'v0.1.1' },
    { commit: 'b'.repeat(40) },
    { sha256: 'c'.repeat(64) },
    { owner: 'other' },
    { publishedInstall: false },
    { postPublishSmoke: false },
    { extra: 'not allowed' },
  ])
    assert.throws(() =>
      validatePromotion({ ...promotion, ...changed }, published, release, commit),
    );
  for (const changed of [
    { draft: true },
    { prerelease: false },
    { tag_name: 'v0.1.1' },
    { target_commitish: 'b'.repeat(40) },
    { id: 0 },
  ])
    assert.throws(() =>
      validatePromotion(promotion, published, { ...release, ...changed }, commit),
    );
  assert.throws(() => validatePromotion(promotion, published, release, 'b'.repeat(40)));
});

test('dry-run promotion marks the selected tag latest only after the published gate', () => {
  let latest;
  const dryRun = (record) => {
    const transition = validatePromotion(record, published, release, commit);
    latest = { id: transition.id, tag_name: transition.tag, prerelease: false };
    return latest;
  };
  assert.throws(() => dryRun({ ...promotion, publishedInstall: false }));
  assert.equal(latest, undefined);
  assert.deepEqual(dryRun(promotion), { id: 7, tag_name: 'v0.1.0', prerelease: false });
  validateLatest({ ...release, prerelease: false }, latest, promotion.tag);
  for (const changed of [{ id: 8 }, { tag_name: 'v0.1.1' }, { prerelease: true }])
    assert.throws(() =>
      validateLatest({ ...release, prerelease: false }, { ...latest, ...changed }, promotion.tag),
    );
});

test('release workflow and policy require the controlled promotion gate', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(inputs.phase.options, ['candidate', 'publish', 'promote']);
  assert.equal(inputs.approve_promotion.default, false);
  const promote = workflow.jobs.promote;
  assert.equal(promote.needs, 'authorize');
  assert.equal(promote.environment, 'linewise-release');
  assert.equal(promote.permissions.contents, 'write');
  assert.ok(promote.if.includes("inputs.phase == 'promote'"));
  assert.ok(promote.if.includes('inputs.approve_promotion'));
  assert.ok(promote.steps.some((step) => step.run?.includes('release-promote.mjs verify')));
  assert.ok(promote.steps.some((step) => step.run?.includes('--prerelease=false --latest')));
  assert.ok(!workflow.jobs.publish.steps.some((step) => step.run?.includes('--latest')));
  const policy = readFileSync('RELEASE.md', 'utf8');
  assert.ok(policy.includes('It never marks latest.'));
  assert.ok(policy.includes('release:promote record'));
  assert.ok(policy.includes('approve_promotion'));
  assert.ok(policy.includes('published installation/smoke record'));
});
