import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(new URL('./vscode-loader.js', import.meta.url), import.meta.url);
const { MemoryConfigurator } = await import('../memory-config.js');
const { fixture, reset, Uri } = await import('./vscode-fixture.js');

const workspace = {
  name: 'workspace',
  uri: Uri.file('/workspace'),
  index: 0,
};

function configurator(presentation?: Record<string, unknown>) {
  let reconnects = 0;
  return {
    view: new MemoryConfigurator({
      presentation: () => presentation as never,
      connected: () => presentation?.connected === true,
      reconnect: async () => {
        reconnects += 1;
      },
    }),
    get reconnects() {
      return reconnects;
    },
  };
}

test('first run offers Project and saves selectors plus auto flags', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.information = 'Enable Project';
  fixture.quickPicks = ['off', 'inherit'];
  fixture.approval = 'Apply for new sessions';
  const configured = configurator();
  await configured.view.show();
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'project');
  assert.equal(fixture.configuration.get('omp.memory.autoRecall'), false);
  assert.equal(fixture.configuration.get('omp.memory.autoRetain'), 'inherit');
  assert.equal(fixture.warnings[0]?.message, 'Apply Linewise memory policy?');
  assert.match(fixture.warnings[0]?.detail ?? '', /Project: Isolated project bank/);
  assert.equal(configured.reconnects, 0);
});

test('explicit policy applies and reconnects with the selected auto flags', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'inherit');
  fixture.quickPicks = ['profile-shared', 'on', 'off'];
  fixture.approval = 'Apply and reconnect';
  let reconnects = 0;
  const view = new MemoryConfigurator({
    presentation: () => ({ connected: true, effective: 'off', source: 'omp' }) as never,
    connected: () => true,
    reconnect: async () => {
      reconnects += 1;
    },
  });
  await view.show();
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'profile-shared');
  assert.equal(fixture.configuration.get('omp.memory.autoRecall'), true);
  assert.equal(fixture.configuration.get('omp.memory.autoRetain'), false);
  assert.match(fixture.warnings[0]?.detail ?? '', /Profile shared/);
  assert.equal(reconnects, 1);
});

test('local-files warns about shared storage and cancellation writes nothing', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'inherit');
  fixture.quickPicks = ['local-files', 'inherit', 'inherit'];
  const view = new MemoryConfigurator({
    presentation: () => undefined,
    connected: () => false,
    reconnect: async () => {},
  });
  await view.show();
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'inherit');
  assert.match(fixture.warnings[0]?.detail ?? '', /shared across this OMP profile/);
  assert.doesNotMatch(fixture.warnings[0]?.detail ?? '', /applied/i);
});

test('Use OMP Configuration preserves inheritance without a prompt', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.information = 'Use OMP Configuration';
  const view = new MemoryConfigurator({
    presentation: () => undefined,
    connected: () => false,
    reconnect: async () => {},
  });
  await view.show();
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'inherit');
  assert.deepEqual(fixture.warnings, []);
});

test('first run can explicitly disable memory', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.information = 'Off';
  const view = new MemoryConfigurator({
    presentation: () => undefined,
    connected: () => false,
    reconnect: async () => {},
  });
  await view.show();
  assert.equal(fixture.configuration.get('omp.memory.policy'), 'off');
  assert.deepEqual(fixture.warnings, []);
});

test('configuration refuses without a workspace folder', async () => {
  reset();
  fixture.roots = [];
  const view = new MemoryConfigurator({
    presentation: () => undefined,
    connected: () => false,
    reconnect: async () => {},
  });
  await view.show();
  assert.match(fixture.warnings[0]?.message ?? '', /Open a workspace folder/);
});

test('enabling auto-retain discloses that automatic writes bypass the approval card', async () => {
  reset();
  fixture.roots = [workspace];
  fixture.configuration.set('omp.memory.policy', 'inherit');
  fixture.quickPicks = ['project', 'inherit', 'on'];
  fixture.approval = 'Apply for new sessions';
  const view = new MemoryConfigurator({
    presentation: () => ({ effective: 'mnemopi', autoRetain: false }) as never,
    connected: () => true,
    reconnect: async () => {},
  });
  await view.show();
  assert.equal(fixture.configuration.get('omp.memory.autoRetain'), true);
  assert.match(fixture.warnings[0]?.detail ?? '', /without a per-write approval card/);
  assert.match(
    fixture.warnings[0]?.detail ?? '',
    /Manual retain and memory_edit calls still prompt/,
  );
});
