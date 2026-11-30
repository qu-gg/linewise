import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { profile, validateAcceptance, validateCandidate } from './release.mjs';
import { validateMaintainer } from './release-run.mjs';

const promotionKeys = [
  'commit',
  'owner',
  'postPublishSmoke',
  'publishedInstall',
  'schema',
  'sha256',
  'tag',
].sort();

async function json(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

export function promotionArguments(args) {
  const [directory, output, flag] = args;
  assert.ok(
    directory && output,
    'Usage: release-promote.mjs record PUBLISHED_DIRECTORY OUTPUT_JSON --published-install-smoke-passed',
  );
  assert.equal(args.length, 3);
  assert.equal(flag, '--published-install-smoke-passed');
  assert.ok(
    !path.resolve(output).startsWith(`${path.resolve(directory)}${path.sep}`),
    'Keep the promotion record outside the published release directory',
  );
  return { directory, output };
}

export async function publishedEvidence(directory) {
  const candidate = await json(path.join(directory, 'release-candidate.json'));
  const acceptance = await json(path.join(directory, 'release-acceptance.json'));
  const manifest = {
    name: 'vs-omp',
    publisher: 'vs-omp-local',
    version: candidate.version,
    license: 'MIT',
  };
  validateCandidate(candidate, manifest, candidate.commit);
  validateAcceptance(acceptance, candidate);
  const assets = [
    candidate.package.file,
    'SHA256SUMS',
    'release-candidate.json',
    'release-notes.md',
    'release-acceptance.json',
  ].sort();
  assert.deepEqual(
    (await readdir(directory)).sort(),
    assets,
    'Unexpected published release assets',
  );
  const bytes = await readFile(path.join(directory, candidate.package.file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha256, candidate.package.sha256, 'Published VSIX checksum changed');
  assert.equal(bytes.length, candidate.package.size, 'Published VSIX size changed');
  assert.equal(
    await readFile(path.join(directory, 'SHA256SUMS'), 'utf8'),
    `${sha256}  ${candidate.package.file}\n`,
    'Published checksum manifest changed',
  );
  return { candidate, acceptance, sha256 };
}

export function validatePromotion(promotion, published, release, tagCommit) {
  assert.deepEqual(
    Object.keys(promotion).sort(),
    promotionKeys,
    'Unexpected promotion record fields',
  );
  assert.equal(promotion.schema, 1);
  assert.equal(promotion.tag, published.candidate.tag);
  assert.equal(promotion.commit, published.candidate.commit);
  assert.equal(promotion.sha256, published.candidate.package.sha256);
  assert.equal(promotion.owner, published.acceptance.owner);
  validateMaintainer(promotion.owner);
  assert.equal(promotion.publishedInstall, true);
  assert.equal(promotion.postPublishSmoke, true);
  assert.equal(release.tag_name, published.candidate.tag);
  assert.ok(
    Number.isSafeInteger(release.id) && release.id > 0,
    'Published release has no identity',
  );
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, true, 'Promotion requires a published prerelease');
  assert.equal(release.target_commitish, published.candidate.commit);
  assert.match(tagCommit, /^[a-f0-9]{40}$/);
  assert.equal(tagCommit, published.candidate.commit, 'Published tag points at another commit');
  return { tag: published.candidate.tag, id: release.id, prerelease: false, latest: true };
}

export function validateLatest(release, latest, tag) {
  assert.equal(release.tag_name, tag);
  assert.equal(release.draft, false);
  assert.equal(release.prerelease, false);
  assert.equal(latest.tag_name, tag);
  assert.equal(latest.prerelease, false);
  assert.equal(latest.id, release.id);
}

export async function recordPromotion(directory, output) {
  const { candidate, acceptance, sha256 } = await publishedEvidence(directory);
  const promotion = {
    schema: 1,
    tag: candidate.tag,
    commit: candidate.commit,
    sha256,
    owner: acceptance.owner,
    publishedInstall: true,
    postPublishSmoke: true,
  };
  assert.deepEqual(Object.keys(promotion).sort(), promotionKeys);
  assert.equal(profile, candidate.profile);
  await writeFile(output, `${JSON.stringify(promotion, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return promotion;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'record') {
    const { directory, output } = promotionArguments(args);
    await recordPromotion(directory, output);
    console.log(`Published installation/smoke record written: ${output}`);
    return;
  }
  if (command === 'verify') {
    const [directory, promotionFile, releaseFile, tagCommit] = args;
    assert.ok(
      directory && promotionFile && releaseFile && tagCommit,
      'Usage: release-promote.mjs verify PUBLISHED_DIRECTORY PROMOTION_JSON RELEASE_JSON TAG_COMMIT',
    );
    const transition = validatePromotion(
      await json(promotionFile),
      await publishedEvidence(directory),
      await json(releaseFile),
      tagCommit,
    );
    console.log(JSON.stringify(transition));
    return;
  }
  if (command === 'verify-latest') {
    const [releaseFile, latestFile, tag] = args;
    assert.ok(
      releaseFile && latestFile && tag,
      'Usage: release-promote.mjs verify-latest RELEASE_JSON LATEST_JSON TAG',
    );
    validateLatest(await json(releaseFile), await json(latestFile), tag);
    console.log(`Latest release verified: ${tag}`);
    return;
  }
  throw new Error('Unknown release promotion command');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
