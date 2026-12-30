import { runTests } from '@vscode/test-electron';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  runNativeDialogs,
  driveLiveQuestions,
  driveLiveTerminals,
  driveTerminalControls,
} from './native-dialogs.mjs';
import { liveSettings } from './live-guard.mjs';
import { driveLiveUX } from './live-ux.mjs';
import { ensureTestDisplay } from './test-display.mjs';
import { driveDocsCapture, driveNativeUX } from './native-ux.mjs';
import { driveReadmeGif } from './readme-gif.mjs';

const live = process.env.VS_OMP_LIVE_TESTS === '1';
const docsCapture = process.env.VS_OMP_CAPTURE_DOCS === '1';
const readmeGif = process.env.VS_OMP_README_GIF_CAPTURE === '1';
assert.ok(!(docsCapture && readmeGif), 'Capture modes are mutually exclusive.');
if (live) liveSettings();
await ensureTestDisplay();
const questions =
  live && ['questions', 'mixed-questions', 'mixed-session'].includes(process.env.VS_OMP_LIVE_CASE);
const terminals = live && process.env.VS_OMP_LIVE_CASE === 'terminal-handoff';
const nativeInput = questions || terminals;
const liveUx = live && !nativeInput && Boolean(process.env.VS_OMP_LIVE_UX_READY);

const installed = process.env.VS_OMP_INSTALLED_PROFILE
  ? await realpath(process.env.VS_OMP_INSTALLED_PROFILE)
  : undefined;
if (installed) {
  assert.equal(live, false, 'Installed-profile tests are scripted-only; no live inference');
  assert.ok(installed.startsWith(`${path.resolve('.local-dev/release')}/r01-authorization-`));
  assert.ok(['fresh-install', 'update-rollback'].includes(path.basename(installed)));
}

function failureText(error) {
  return [String(error), ...(error?.errors ?? []).map(String)].join('\n');
}

function isInfrastructure(error) {
  return /display|Xvfb|xvfb|OMP executable|authentication|credential/i.test(failureText(error));
}

async function observerClassification(file) {
  try {
    const report = JSON.parse(await readFile(file, 'utf8'));
    if ((report.refused || []).some((reason) => /budget|deadline/i.test(reason))) return 'budget';
    if (process.env.VS_OMP_LIVE_REQUIRED_TOOLS === '1' && report.tools?.length === 0)
      return 'model-capability';
  } catch {
    // The observer report may be absent for setup failures.
  }
  return undefined;
}

async function stateClassification(userData) {
  try {
    const root = path.join(userData, 'User', 'workspaceStorage');
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.filter((candidate) => candidate.isDirectory())) {
      try {
        const state = await readFile(
          path.join(root, entry.name, 'vs-omp-local.vs-omp', 'state.json'),
          'utf8',
        );
        if (/Rate limit exceeded|free-models-per-day/i.test(state)) return 'provider-transient';
      } catch {
        // Only completed extension turns have a readable state file.
      }
    }
  } catch {
    // A missing profile is a product failure, not a provider failure.
  }
  return undefined;
}

async function hintClassification(file) {
  try {
    const hint = JSON.parse(await readFile(`${file}.failure-hint.json`, 'utf8'));
    if (hint.classification === 'model-capability') return hint.classification;
  } catch {
    // A passing scenario or a product failure leaves no model-capability hint.
  }
  return undefined;
}

async function classifyLiveFailure(file, userData, error) {
  if (isInfrastructure(error)) return 'infrastructure';
  return (
    (await hintClassification(file)) ??
    (await observerClassification(file)) ??
    (await stateClassification(userData)) ??
    'product-regression'
  );
}

async function isolatedExtension(directory) {
  if (process.env.VS_OMP_VSIX) {
    const extracted = path.join(directory, 'package');
    execFileSync('unzip', ['-q', path.resolve(process.env.VS_OMP_VSIX), '-d', extracted]);
    return path.join(extracted, 'extension');
  }
  const isolated = path.join(directory, 'isolated-extension');
  for (const relative of [
    'package.json',
    'dist/extension.cjs',
    'dist/omp-guard.js',
    'dist/omp-agents',
    'dist/review.js',
    'dist/speech-worker.cjs',
    'dist/sherpa',
    'dist/playwright',
    'dist/pty',
    'dist/webview',
  ]) {
    const destination = path.join(isolated, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(process.cwd(), relative), destination, { recursive: true });
  }
  return isolated;
}

const directory = await mkdtemp(path.join(os.tmpdir(), 'vs-omp-extension-'));
const profile = installed || directory;
const workspace = path.join(profile, 'workspace');
const workspaceFile = path.join(
  profile,
  installed ? 'test.code-workspace' : 'native.code-workspace',
);
const userData = path.join(profile, 'user-data');
const docsReady = path.join(directory, 'docs-ready');
const docsDone = path.join(directory, 'docs-done');
const settingsFile = path.join(userData, 'User', 'settings.json');
const originalSettings = installed ? await readFile(settingsFile) : undefined;
const installedFolders = installed
  ? (await readdir(path.join(profile, 'extensions'))).filter((name) =>
      name.startsWith('vs-omp-local.vs-omp-'),
    )
  : [];
if (installed) assert.equal(installedFolders.length, 1, 'Require one installed OMP package');
const installedExtension = installed
  ? await realpath(path.join(profile, 'extensions', installedFolders[0]))
  : undefined;
if (installed) {
  await rm(path.join(userData, 'DevToolsActivePort'), { force: true });
  const markers = await readdir(workspace);
  for (const name of markers) {
    if (/^native-onboarding-(missing|incompatible|auth|connected)(\.json|-checked)$/.test(name))
      await rm(path.join(workspace, name));
  }
}
let liveReport;
if (live) {
  await chmod(path.resolve('scripts/live-omp.mjs'), 0o755);
  const reports = path.resolve('reports', 'live');
  await mkdir(reports, { recursive: true, mode: 0o700 });
  const run = await mkdtemp(path.join(reports, 'run-'));
  liveReport = path.join(run, 'observer.json');
  console.log(`Live test report: ${liveReport}`);
}
await mkdir(workspace, { recursive: true });
if (!live && !installed)
  await writeFile(workspaceFile, JSON.stringify({ folders: [{ path: workspace }] }));
await writeFile(
  path.join(workspace, 'AGENTS.md'),
  'VS_OMP_INSTRUCTION_DISCOVERY_SENTINEL: preserve existing user work.\n',
);
await mkdir(userData, { recursive: true });
await mkdir(path.join(userData, 'User'), { recursive: true });
await writeFile(
  settingsFile,
  JSON.stringify({
    ...(originalSettings ? JSON.parse(originalSettings.toString('utf8')) : {}),
    'task.saveBeforeRun': 'never',
    'omp.notifications.delivery': 'workbench',
    ...(process.env.OMP_EXECUTABLE ? { 'omp.executablePath': process.env.OMP_EXECUTABLE } : {}),
    ...(installed
      ? { 'omp.permissions.defaultMode': 'rules', 'omp.permissions.useDefaultRules': true }
      : {}),
  }),
  { mode: 0o600 },
);
let passed = false;
let liveError;
try {
  const extensionDevelopmentPath = installed ? undefined : await isolatedExtension(directory);
  const resourcesFixture = path.join(directory, 'resource-fixture');
  await mkdir(resourcesFixture);
  await writeFile(
    path.join(resourcesFixture, 'package.json'),
    JSON.stringify({
      name: 'omp-native-resource-fixture',
      publisher: 'vs-omp-fixture',
      version: '0.0.0',
      engines: { vscode: '^1.147.0' },
      contributes: {
        notebooks: [
          {
            type: 'omp-parity-fixture',
            displayName: 'Parity Notebook Fixture',
            selector: [{ filenamePattern: '*.ompnotebook' }, { filenamePattern: '*.ipynb' }],
          },
        ],
      },
    }),
  );
  if (!live && !installed && !docsCapture && !readmeGif) await runNativeDialogs(directory);
  const testOptions = {
    vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || '/usr/share/code/code',
    extensionDevelopmentPath: extensionDevelopmentPath
      ? [extensionDevelopmentPath, resourcesFixture]
      : [resourcesFixture],
    extensionTestsPath: path.join(
      process.cwd(),
      `dist/test/${live ? 'live' : 'extension'}.integration.cjs`,
    ),
    extensionTestsEnv: {
      ELECTRON_RUN_AS_NODE: undefined,
      VS_OMP_TEST_FIXTURE: path.join(
        process.cwd(),
        live ? 'scripts/live-guard.mjs' : 'scripts/history-fixture.mjs',
      ),
      VS_OMP_FIXTURE_NATIVE: '1',
      ...(process.env.OMP_EXECUTABLE ? { OMP_EXECUTABLE: process.env.OMP_EXECUTABLE } : {}),
      ...(process.env.VS_OMP_BROWSER_EXECUTABLE
        ? { VS_OMP_BROWSER_EXECUTABLE: process.env.VS_OMP_BROWSER_EXECUTABLE }
        : {}),
      VS_OMP_EXPECTED_EXTENSION_PATH: installedExtension,
      VS_OMP_UX_REOPEN: undefined,
      VS_OMP_DOCS_CAPTURE: docsCapture ? '1' : undefined,
      VS_OMP_README_GIF_CAPTURE: readmeGif ? '1' : undefined,
      VS_OMP_DOCS_READY: docsReady,
      VS_OMP_DOCS_DONE: docsDone,
      VS_OMP_FIXTURE_CONTEXT: path.join(directory, 'provider-context.json'),
      ...(live
        ? {
            VS_OMP_LIVE_TESTS: '1',
            VS_OMP_LIVE_MODEL: process.env.VS_OMP_LIVE_MODEL,
            VS_OMP_LIVE_CASE: process.env.VS_OMP_LIVE_CASE,
            VS_OMP_LIVE_SECONDS: process.env.VS_OMP_LIVE_SECONDS,
            VS_OMP_LIVE_REQUESTS: process.env.VS_OMP_LIVE_REQUESTS,
            VS_OMP_LIVE_TOOLS: process.env.VS_OMP_LIVE_TOOLS,
            VS_OMP_LIVE_TOKENS: process.env.VS_OMP_LIVE_TOKENS,
            VS_OMP_LIVE_RUN_SECONDS: process.env.VS_OMP_LIVE_RUN_SECONDS,
            VS_OMP_LIVE_UX_READY: process.env.VS_OMP_LIVE_UX_READY,
            VS_OMP_LIVE_UX_DONE: process.env.VS_OMP_LIVE_UX_DONE,
            ...(process.env.VS_OMP_LIVE_TRANSPORT ? { VS_OMP_LIVE_TRANSPORT: '1' } : {}),
            VS_OMP_LIVE_REPORT: liveReport,
            VS_OMP_LIVE_FAILURE_HINT: `${liveReport}.failure-hint.json`,
            VS_OMP_LIVE_USER_DATA: userData,
            VS_OMP_LIVE_SOURCE_ROOT: process.cwd(),
            VS_OMP_LIVE_EXECUTABLE: path.resolve('scripts/live-omp.mjs'),
          }
        : {}),
    },
    launchArgs: [
      live ? workspace : workspaceFile,
      '--no-sandbox',
      '--disable-gpu',
      '--password-store=basic',
      ...(!installed ? ['--disable-extensions'] : []),
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      ...(nativeInput || liveUx || !live
        ? ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0']
        : []),
      '--user-data-dir',
      userData,
      '--shared-data-dir',
      path.join(profile, 'shared-data'),
      '--extensions-dir',
      path.join(profile, 'extensions'),
    ],
  };
  const testing = runTests(testOptions);
  const outcomes = await Promise.allSettled([
    testing,
    ...(!live
      ? [
          readmeGif
            ? driveReadmeGif(userData, workspace, docsReady, docsDone)
            : docsCapture
              ? driveDocsCapture(userData, workspace, docsReady, docsDone)
              : driveNativeUX(userData, workspace, !!installed),
          ...(!installed && !docsCapture && !readmeGif
            ? [driveTerminalControls(userData, workspace)]
            : []),
        ]
      : []),
    ...(liveUx
      ? [
          driveLiveUX({
            userData,
            report: liveReport,
            ready: process.env.VS_OMP_LIVE_UX_READY,
            done: process.env.VS_OMP_LIVE_UX_DONE,
            output: process.env.VS_OMP_LIVE_UX_OUTPUT,
            resultFile: process.env.VS_OMP_LIVE_RESULT_FILE,
            scenario: process.env.VS_OMP_LIVE_CASE,
            model: process.env.VS_OMP_LIVE_MODEL,
            timeoutMs: liveSettings().seconds * 1000,
          }),
        ]
      : []),
    ...(nativeInput
      ? [
          (terminals ? driveLiveTerminals : driveLiveQuestions)(
            userData,
            workspace,
            liveReport,
            liveSettings().seconds * 1000,
          ),
        ]
      : []),
  ]);
  const failures = outcomes.filter((outcome) => outcome.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map((outcome) => outcome.reason));
  if (!live && !installed && !docsCapture && !readmeGif)
    await runTests({
      ...testOptions,
      extensionTestsEnv: { ...testOptions.extensionTestsEnv, VS_OMP_UX_REOPEN: '1' },
    });
  passed = true;
} catch (error) {
  liveError = error;
  if (liveReport)
    await writeFile(
      `${liveReport}.failure.json`,
      JSON.stringify({ passed: false, error: String(error) }),
      { mode: 0o600 },
    );
  throw error;
} finally {
  if (originalSettings) await writeFile(settingsFile, originalSettings, { mode: 0o600 });
  if (live && process.env.VS_OMP_LIVE_RESULT_FILE) {
    const classification = passed
      ? 'pass'
      : await classifyLiveFailure(liveReport, userData, liveError);
    const result = { scenario: process.env.VS_OMP_LIVE_CASE, passed, classification };
    try {
      const report = JSON.parse(await readFile(liveReport, 'utf8'));
      Object.assign(result, {
        reportFile: liveReport,
        requests: report.requests?.length ?? 0,
        tools: report.tools?.length ?? 0,
        usage: report.usage ?? [],
      });
    } catch {
      // Setup failures may not leave an observer report.
    }
    await writeFile(process.env.VS_OMP_LIVE_RESULT_FILE, JSON.stringify(result), { mode: 0o600 });
    await rm(`${liveReport}.failure-hint.json`, { force: true });
  }
  if (passed) await rm(directory, { recursive: true, force: true });
  else console.error(`Retained failed extension-fixture evidence: ${directory}`);
}
