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
  assert.deepEqual((await readConfig()).compaction, { thresholdTokens: 256000 });
  assert.equal(host.status()!.compactionThresholdTokens, 256000);
  const args = transport.started!.args;
  assert.equal(args[args.indexOf('--config') + 1], configFile());

  fixture.configuration.set('omp.context.compactionThresholdTokens', 512000);
  assert.equal(host.status()!.compactionThresholdTokens, 256000);
  assert.deepEqual((await readConfig()).compaction, { thresholdTokens: 256000 });

  transport.nextSessionId = 'compaction-second';
  await host.request({ type: 'new' });
  assert.deepEqual((await readConfig()).compaction, { thresholdTokens: 512000 });
  assert.equal(host.status()!.compactionThresholdTokens, 512000);

  fixture.configuration.set('omp.context.compactionThresholdTokens', 15999);
  transport.nextSessionId = 'compaction-third';
  await host.request({ type: 'new' });
  assert.equal((await readConfig()).compaction, undefined);
  assert.equal(host.status()!.compactionThresholdTokens, undefined);
});
