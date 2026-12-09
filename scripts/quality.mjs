import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ensureTestDisplay } from './test-display.mjs';
import { runNativeDriver } from './native-retry.mjs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 11)) {
  console.error(
    'Quality checks require Node 24.11+ (24 LTS recommended). Select Node 24, then run npm ci. See QUALITY.md. The extension runtime is unchanged.',
  );
  process.exit(1);
}

function label(script, args) {
  const command = script === '--test' ? 'node --test' : script;
  if (!args.length) return command;
  const shown = args.slice(0, 2).join(' ');
  return `${command} ${shown}${args.length > 2 ? ` +${args.length - 2}` : ''}`;
}

export function run(script, args = [], env = process.env) {
  const step = label(script, args);
  const started = Date.now();
  console.log(`▶ ${step}`);
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  console.log(`✓ ${step} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
}

const tasks = {
  versions: () => run('scripts/version-check.mjs'),
  public: () => run('scripts/public-check.mjs'),
  lint: () => run('node_modules/eslint/bin/eslint.js', ['.', '--max-warnings', '0']),
  format: () => run('node_modules/prettier/bin/prettier.cjs', ['--check', '.']),
  typecheck: () => run('node_modules/typescript-compiler/bin/tsc', ['-p', '.', '--noEmit']),
  selftest: () =>
    run('--test', [
      'quality/metrics.test.mjs',
      'quality/architecture.test.mjs',
      'quality/release.test.mjs',
      'quality/release-runtime.test.mjs',
      'quality/release-promotion.test.mjs',
      'quality/version.test.mjs',
      'quality/live.test.mjs',
      'quality/live-transport.test.mjs',
      'quality/live-models.test.mjs',
      'quality/live-budget.test.mjs',
      'quality/live-matrix.test.mjs',
      'quality/live-report.test.mjs',
      'quality/live-ux.test.mjs',
      'quality/customization.test.mjs',
      'quality/test-display.test.mjs',
    ]),
  coverage: () => run('scripts/coverage.mjs'),
  metrics: () => run('quality/metrics.mjs'),
  architecture: () => run('quality/architecture.mjs'),
};

async function nativeTests() {
  run('--test', ['quality/test-display.test.mjs', 'quality/test-display.integration.mjs']);
  run('node_modules/typescript-compiler/bin/tsc', ['-p', '.']);
  run('scripts/build.mjs');
  run('scripts/delegation-child.mjs');
  run('scripts/delegation-child.mjs', ['--stop']);
  run('--test', ['quality/live-transport.test.mjs', 'quality/customization.test.mjs'], {
    ...process.env,
    VS_OMP_NATIVE_TRANSPORT_TESTS: '1',
    VS_OMP_NATIVE_CUSTOMIZATION_TESTS: '1',
  });
  run('scripts/search-probe.mjs');
  run('scripts/test-provider.mjs');
  run('scripts/terminal-probe.mjs');
  run('scripts/memory-probe.mjs');
  run('scripts/memory-inspector-probe.mjs');
  await runNativeDriver('scripts/terminal-lifecycle.mjs', [], { env: process.env });
  run('dist/test/browser.integration.js');
  run('scripts/acp-spike.mjs', [], {
    ...process.env,
    OMP_SPIKE_TERMINALS: '1',
    OMP_SPIKE_HISTORY: '0',
    OMP_SPIKE_PROMPT: '0',
    OMP_SPIKE_CONTEXT: '0',
  });
  await runNativeDriver('scripts/test-extension.mjs', [], {
    env: { ...process.env, VS_OMP_LIVE_TESTS: undefined },
  });
  run('scripts/history-crashes.mjs', [], { ...process.env, VS_OMP_CRASH_STAGES: undefined });
  run('scripts/acp-spike.mjs', [], {
    ...process.env,
    OMP_SPIKE_TOOLS: '1',
    OMP_SPIKE_TERMINALS: '0',
    OMP_SPIKE_HISTORY: '0',
    OMP_SPIKE_PROMPT: '0',
    OMP_SPIKE_CONTEXT: '0',
  });
}

function unitTests() {
  run('node_modules/typescript-compiler/bin/tsc', ['-p', '.']);
  run('scripts/build.mjs');
  const tests = readdirSync('dist/test')
    .filter((file) => file.endsWith('.test.js'))
    .map((file) => `dist/test/${file}`);
  if (!tests.length) throw new Error('No deterministic tests were discovered.');
  run('--test', tests);
}

function check() {
  for (const [name, action] of Object.entries(tasks)) {
    console.log(`Quality check: ${name}`);
    action();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2] ?? 'check';
  if (['native', 'release', 'live'].includes(command)) await ensureTestDisplay();
  if (tasks[command]) tasks[command]();
  else if (command === 'test') unitTests();
  else if (command === 'check') check();
  else if (command === 'native') await nativeTests();
  else if (command === 'live') {
    const { liveSettings } = await import('./live-guard.mjs');
    liveSettings();
    run('node_modules/typescript-compiler/bin/tsc', ['-p', '.']);
    run('scripts/build.mjs');
    run('scripts/test-extension.mjs');
  } else if (command === 'release') {
    check();
    await nativeTests();
  } else throw new Error(`Unknown quality command: ${command}`);
}
