import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream, readFileSync } from 'node:fs';
import { access, chmod, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OMP_TESTED_VERSION } from './version-policy.mjs';

const pins = JSON.parse(readFileSync(new URL('./runtime-pins.json', import.meta.url), 'utf8'));

export const OMP_CACHE = path.resolve('.local-dev/omp');

async function digest(file) {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

export function ompDownload(version = OMP_TESTED_VERSION, platform = 'linux-x64') {
  const asset = platform === 'linux-x64' ? 'omp-linux-x64' : `omp-${platform}`;
  return {
    url: `https://github.com/can1357/oh-my-pi/releases/download/v${version}/${asset}`,
    asset,
    sha256: pins.omp?.[version]?.[platform],
  };
}

export async function resolveOMP({ version = OMP_TESTED_VERSION, cache = OMP_CACHE } = {}) {
  const download = ompDownload(version);
  assert.match(download.sha256 ?? '', /^[a-f0-9]{64}$/, 'Missing pinned OMP runtime checksum');
  const directory = path.join(cache, version);
  const target = path.join(directory, download.asset);
  try {
    await access(target);
    assert.equal(await digest(target), download.sha256, 'Cached OMP binary checksum changed');
    return target;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${target}.download`;
  await rm(temporary, { force: true });
  const response = await fetch(download.url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(5 * 60_000),
  });
  assert.equal(response.ok, true, `OMP download failed with HTTP ${response.status}`);
  assert.ok(response.body, 'OMP download returned no body');
  try {
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { mode: 0o600 }));
    assert.equal(
      await digest(temporary),
      download.sha256,
      'Downloaded OMP binary checksum changed',
    );
    await chmod(temporary, 0o755);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await resolveOMP());
}
