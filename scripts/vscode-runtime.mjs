import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { VSCODE_TESTED_VERSION } from './version-policy.mjs';

export const VSCODE_CACHE = path.resolve('.local-dev/vscode');
const ATTEMPTS = 5;

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function size(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

export function vscodeDownload(version = VSCODE_TESTED_VERSION) {
  return {
    url: `https://update.code.visualstudio.com/${version}/linux-x64/stable`,
    directory: `vscode-linux-x64-${version}`,
  };
}

async function download(url, archive) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const offset = await size(archive);
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        headers: offset ? { range: `bytes=${offset}-` } : {},
        signal: AbortSignal.timeout(10 * 60_000),
      });
      assert.ok(response.ok, `VS Code download failed with HTTP ${response.status}`);
      assert.ok(response.body, 'VS Code download returned no body');
      const append = offset > 0 && response.status === 206;
      if (offset > 0 && !append) await rm(archive, { force: true });
      await pipeline(
        Readable.fromWeb(response.body),
        createWriteStream(archive, { flags: append ? 'a' : 'w', mode: 0o600 }),
      );
      return;
    } catch (error) {
      const current = await size(archive);
      if (attempt === ATTEMPTS) throw error;
      console.log(
        `VS Code download interrupted at ${current} bytes (attempt ${attempt}/${ATTEMPTS}); resuming`,
      );
    }
  }
}

export async function resolveVSCode(cache = VSCODE_CACHE, version = VSCODE_TESTED_VERSION) {
  const downloadInfo = vscodeDownload(version);
  const directory = path.join(cache, downloadInfo.directory);
  const launcher = path.join(directory, 'bin', 'code');
  const gui = path.join(directory, 'code');
  const complete = path.join(directory, 'is-complete');
  if (await exists(complete)) return gui;
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const archive = path.join(cache, `${downloadInfo.directory}.tar.gz`);
  await download(downloadInfo.url, archive);
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const extract = spawnSync('tar', ['-xzf', archive, '--strip-components=1', '-C', directory], {
    encoding: 'utf8',
  });
  assert.equal(extract.status, 0, `VS Code archive extraction failed: ${extract.stderr?.trim()}`);
  await chmod(launcher, 0o755);
  await chmod(gui, 0o755);
  const probe = spawnSync(launcher, ['--version'], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  });
  assert.equal(probe.status, 0, 'Downloaded VS Code launcher did not run');
  assert.equal(probe.stdout.split('\n')[0], version, 'Downloaded VS Code version changed');
  await writeFile(complete, `${version}\n`, { mode: 0o600 });
  await rm(archive, { force: true });
  const entries = await readdir(directory);
  assert.ok(entries.includes('resources'), 'Downloaded VS Code archive is incomplete');
  return gui;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await resolveVSCode());
}
