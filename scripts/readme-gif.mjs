import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { approvalFrame, clearNotifications, signalFile } from './native-dialogs.mjs';

const exec = promisify(execFile);
const task = 'Change Header: and Footer: to uppercase in review-sample.ts.';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function toolVersion(command, args) {
  try {
    return (await exec(command, args)).stdout.split('\n')[0];
  } catch {
    return 'unknown';
  }
}

function reviewSampleOriginal() {
  return [
    "export function formatHeader(value = '') {",
    '  return `Header: ${value}`;',
    '}',
    '',
    'export const sampleRows = [',
    ...'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'
      .split(' ')
      .map((word) => `  '${word}',`),
    '];',
    '',
    "export function formatFooter(value = '') {",
    '  return `Footer: ${value}`;',
    '}',
    '',
  ].join('\n');
}

async function captureFrame(page, output, index) {
  const file = path.join(output, `frame-${String(index).padStart(3, '0')}.png`);
  await page.screenshot({ path: file, animations: 'disabled' });
  await chmod(file, 0o600);
  return file;
}

async function encodeGif(output, frameFiles) {
  const gif = path.join(output, 'linewise-flow.gif');
  const filter =
    'scale=600:-1:flags=lanczos,split[s0][s1];' +
    '[s0]palettegen=max_colors=128:stats_mode=diff[p];' +
    '[s1][p]paletteuse=dither=bayer:bayer_scale=3';
  await exec('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-framerate',
    '1.5',
    '-start_number',
    '0',
    '-i',
    path.join(output, 'frame-%03d.png'),
    '-vf',
    filter,
    '-loop',
    '0',
    gif,
  ]);
  assert.equal((await readdir(output)).filter((file) => file.endsWith('.png')).length, frameFiles);
  return gif;
}

async function recordFrames(page, frame, output) {
  const frames = [];
  const seen = new Set();
  const capture = async () => {
    const file = await captureFrame(page, output, frames.length);
    const hash = sha256(await readFile(file));
    if (seen.has(hash)) {
      await rm(file);
      return false;
    }
    seen.add(hash);
    frames.push(file);
    return true;
  };
  await frame.locator('#prompt').fill(task);
  await page.waitForTimeout(400);
  await capture();
  await frame.locator('#prompt').press('Enter');
  const answer = frame.locator('.assistant-answer').last();
  const review = frame.locator('.file-review').last();
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(350);
    await capture();
    if ((await answer.isVisible()) && (await review.isVisible())) break;
  }
  await answer.waitFor({ state: 'visible' });
  await review.waitFor({ state: 'visible' });
  await frame.locator('#prompt').fill('');
  await page.waitForTimeout(500);
  await capture();
  assert.ok(frames.length >= 2, 'README GIF requires at least two distinct frames.');
  return frames;
}

async function writeFlowAssets(frames, output) {
  const gif = await encodeGif(output, frames.length);
  const poster = path.join(output, 'linewise-flow-poster.png');
  await copyFile(frames.at(-1), poster);
  await chmod(poster, 0o600);
  const images = path.resolve('docs/images');
  const gifName = 'linewise-flow.gif';
  const posterName = 'linewise-flow-poster.png';
  await copyFile(gif, path.join(images, gifName));
  await copyFile(poster, path.join(images, posterName));
  await copyFile(poster, path.join(images, 'linewise-chat.png'));
  const manifest = {
    schema: 1,
    task,
    capturedAt: new Date().toISOString(),
    vscode: await toolVersion(process.env.VSCODE_EXECUTABLE || 'code', ['--version']),
    omp: /OMP_TESTED_VERSION = '([^']+)'/.exec(await readFile('src/omp-version.ts', 'utf8'))?.[1],
    viewport: '600x900',
    theme: 'Dark 2026',
    synthetic:
      'Scripted OMP fixture only; zero model requests, credentials, SSH, or network recording services.',
    determinism:
      'Gates and content are fixed; wall-clock transcript time and native rasterization can vary frame pixels. ffmpeg output is deterministic for identical frames.',
    realInferenceRequests: 0,
    transformations: [],
    fixture: 'scripts/history-fixture.mjs',
    gif: {
      file: gifName,
      width: 600,
      height: 900,
      sha256: sha256(await readFile(path.join(images, gifName))),
    },
    poster: {
      file: posterName,
      width: 600,
      height: 900,
      sha256: sha256(await readFile(path.join(images, posterName))),
    },
    frameCount: frames.length,
    durationSeconds: Number((frames.length / 1.5).toFixed(2)),
    gifBytes: (await readFile(path.join(images, gifName))).length,
    encoding: {
      tool: 'ffmpeg',
      version: await toolVersion('ffmpeg', ['-version']),
      framerate: 1.5,
      loop: 0,
      filter:
        'scale=600:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3',
    },
    frames: await Promise.all(
      frames.map(async (file) => ({
        file: path.basename(file),
        sha256: sha256(await readFile(file)),
      })),
    ),
  };
  await writeFile(
    path.join(images, 'linewise-flow.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return { gifName, posterName };
}

export async function driveReadmeGif(userData, workspace, ready, done) {
  assert.ok(ready && done, 'README GIF capture requires ready and done signals.');
  await signalFile(ready, 120000);
  const active = await signalFile(path.join(userData, 'DevToolsActivePort'));
  const port = Number(active.split('\n')[0]);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  await mkdir('reports/native-ux', { recursive: true, mode: 0o700 });
  const output = await mkdtemp('reports/native-ux/gif-');
  await chmod(output, 0o700);
  try {
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent('page'));
    page.setDefaultTimeout(30000);
    const frame = await approvalFrame(page, '#prompt');
    await writeFile(path.join(workspace, 'review-sample.ts'), reviewSampleOriginal(), {
      mode: 0o600,
    });
    await page.getByRole('button', { name: 'Maximize Secondary Side Bar', exact: true }).click();
    await page.setViewportSize({ width: 600, height: 900 });
    await clearNotifications(page);
    const frames = await recordFrames(page, frame, output);
    const { gifName, posterName } = await writeFlowAssets(frames, output);
    await writeFile(done, 'done', { mode: 0o600 });
    console.log(`PASS: README flow GIF capture: ${output}`);
    console.log(`GIF: docs/images/${gifName}; poster: docs/images/${posterName}`);
  } finally {
    await browser.close();
  }
}
