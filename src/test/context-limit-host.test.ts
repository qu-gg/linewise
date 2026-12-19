import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';
import { fixture } from './vscode-fixture.js';

const catalog = JSON.stringify({
  models: [
    { selector: 'openrouter/small', contextWindow: 200_000 },
    { selector: 'openrouter/large', contextWindow: 1_048_576 },
  ],
});

function modelOptions(currentValue = 'openrouter/small') {
  return [
    {
      id: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue,
      options: [
        { name: 'Small', value: 'openrouter/small' },
        { name: 'Large', value: 'openrouter/large' },
      ],
    },
  ];
}

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, 'condition did not become true');
    await tick();
  }
}

test('context limit reflects the model cap and restores Max through the setting and reconnect', async (context) => {
  const host = await setup(context);
  transport.models = catalog;
  transport.configOptions = modelOptions();
  fixture.configuration.set('omp.context.compactionThresholdTokens', 512_000);
  await host.request({ type: 'connect' });

  const status = host.status()!;
  assert.equal(status.connected, true);
  assert.equal(status.sessionId, 'native-session');
  assert.equal(status.contextLimit.available, true);
  assert.equal(status.contextLimit.contextWindow, 200_000);
  assert.deepEqual(
    status.contextLimit.options.map(
      (option: { value: number; disabled: boolean; selected: boolean }) => [
        option.value,
        option.disabled,
        option.selected,
      ],
    ),
    [
      [128_000, false, false],
      [256_000, true, false],
      [512_000, true, false],
      [-1, false, true],
    ],
  );
  assert.equal(status.compactionThresholdTokens, 512_000);

  await host.request({ type: 'contextLimit', tokens: 128_000 });
  assert.equal(fixture.configuration.get('omp.context.compactionThresholdTokens'), 128_000);
  assert.equal(
    JSON.parse(await readFile(path.join(host.storage, 'session-config.json'), 'utf8')).compaction
      .thresholdTokens,
    128_000,
  );
  assert.equal(host.status()!.sessionId, 'native-session');
  assert.equal(host.status()!.compactionThresholdTokens, 128_000);
  assert.deepEqual(
    host
      .status()!
      .contextLimit.options.filter((option: { selected: boolean }) => option.selected)
      .map((option: { value: number }) => option.value),
    [128_000],
  );

  await host.request({ type: 'contextLimit', tokens: -1 });
  assert.equal(fixture.configuration.get('omp.context.compactionThresholdTokens'), -1);
  assert.deepEqual(
    JSON.parse(await readFile(path.join(host.storage, 'session-config.json'), 'utf8')).compaction,
    { midTurnEnabled: false },
  );
  assert.equal(host.status()!.sessionId, 'native-session');
  assert.equal(host.storedState!().sessions.length, 1);
  assert.equal(host.status()!.compactionThresholdTokens, undefined);
});

test('context limit is refused while a prompt is running and does not write or reconnect', async (context) => {
  const host = await setup(context);
  transport.models = catalog;
  transport.configOptions = modelOptions();
  fixture.configuration.set('omp.context.compactionThresholdTokens', 256_000);
  await host.request({ type: 'connect' });

  let release: (() => void) | undefined;
  transport.onPrompt = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    release = resolve;
    return promise;
  };
  const running = host.request({ type: 'prompt', text: 'Hold the session' });
  await waitFor(() => host.status()!.busy && release !== undefined);
  await assert.rejects(
    host.request({ type: 'contextLimit', tokens: 128_000 }),
    /Wait for the current prompt or operation/,
  );
  assert.equal(fixture.configuration.get('omp.context.compactionThresholdTokens'), 256_000);
  release!();
  await running;
});

test('unknown model caps hide the control and refuse changes', async (context) => {
  const host = await setup(context);
  transport.configOptions = modelOptions();
  fixture.configuration.set('omp.context.compactionThresholdTokens', 256_000);
  await host.request({ type: 'connect' });

  assert.deepEqual(host.status()!.contextLimit, {
    available: false,
    contextWindow: undefined,
    options: [],
  });
  await assert.rejects(
    host.request({ type: 'contextLimit', tokens: 128_000 }),
    /does not report a context window/,
  );
  assert.equal(fixture.configuration.get('omp.context.compactionThresholdTokens'), 256_000);
});

test('a failed reconnect keeps the session record and reports the saved setting', async (context) => {
  const host = await setup(context);
  transport.models = catalog;
  transport.configOptions = modelOptions();
  fixture.configuration.set('omp.context.compactionThresholdTokens', 256_000);
  await host.request({ type: 'connect' });
  const sessions = structuredClone(host.storedState!().sessions);

  transport.configError = new Error('backend unavailable');
  fixture.messageListener!({ v: 1, type: 'contextLimit', tokens: 128_000 });
  await waitFor(() => host.status()!.error.includes('Context limit saved'));
  assert.match(
    host.status()!.error,
    /Context limit saved, but reconnecting failed: backend unavailable\. Reconnect to apply it\./,
  );
  assert.equal(fixture.configuration.get('omp.context.compactionThresholdTokens'), 128_000);
  assert.deepEqual(host.storedState!().sessions, sessions);
  assert.equal(host.status()!.connected, false);
  assert.equal(host.status()!.contextLimit.available, false);
});
