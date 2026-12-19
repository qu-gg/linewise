import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './vscode-fixture.js';
import { setup } from './extension-setup.js';
import { transport } from './acp-fixture.js';

test('compaction threshold is exact and confined to the generated session config at connect', async (context) => {
  const host = await setup(context);
  const configFile = (): string => {
    const args = transport.started!.args;
    const file = args[args.indexOf('--config') + 1];
    if (!file) throw new Error('Session config path was not recorded.');
    return file;
  };
  const readConfig = async () => JSON.parse(await readFile(configFile(), 'utf8'));

  fixture.configuration.set('omp.context.compactionThresholdTokens', 256000);
  await host.request({ type: 'connect' });
  assert.deepEqual((await readConfig()).compaction, {
    midTurnEnabled: false,
    thresholdTokens: 256000,
  });
  assert.equal(host.status()!.compactionThresholdTokens, 256000);
  const args = transport.started!.args;
  assert.equal(args[args.indexOf('--config') + 1], configFile());

  fixture.configuration.set('omp.context.compactionThresholdTokens', 512000);
  assert.equal(host.status()!.compactionThresholdTokens, 256000);
  assert.deepEqual((await readConfig()).compaction, {
    midTurnEnabled: false,
    thresholdTokens: 256000,
  });

  transport.nextSessionId = 'compaction-second';
  await host.request({ type: 'new' });
  assert.deepEqual((await readConfig()).compaction, {
    midTurnEnabled: false,
    thresholdTokens: 512000,
  });
  assert.equal(host.status()!.compactionThresholdTokens, 512000);

  fixture.configuration.set('omp.context.compactionThresholdTokens', 15999);
  transport.nextSessionId = 'compaction-third';
  await host.request({ type: 'new' });
  assert.deepEqual((await readConfig()).compaction, { midTurnEnabled: false });
  assert.equal(host.status()!.compactionThresholdTokens, undefined);
});

test('compaction policy surfaces percentage and recent/reserve budgets in the generated session config', async (context) => {
  const host = await setup(context);
  const configFile = (): string => {
    const args = transport.started!.args;
    const file = args[args.indexOf('--config') + 1];
    if (!file) throw new Error('Session config path was not recorded.');
    return file;
  };
  fixture.configuration.set('omp.context.compactionThresholdTokens', -1);
  fixture.configuration.set('omp.context.compactionThresholdPercent', 80);
  fixture.configuration.set('omp.context.compactionKeepRecentTokens', 32000);
  fixture.configuration.set('omp.context.compactionReserveTokens', 16384);
  await host.request({ type: 'connect' });
  assert.deepEqual(JSON.parse(await readFile(configFile(), 'utf8')).compaction, {
    midTurnEnabled: false,
    thresholdPercent: 80,
    keepRecentTokens: 32000,
    reserveTokens: 16384,
  });
  const status = host.status()!;
  assert.equal(status.compactionThresholdPercent, 80);
  assert.equal(status.compactionKeepRecentTokens, 32000);
  assert.equal(status.compactionReserveTokens, 16384);
});
