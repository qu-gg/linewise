import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMemoryPolicy } from '../memory-policy.js';

const inherited = {
  backend: 'mnemopi',
  scope: 'per-project-tagged' as const,
  autoRecall: true,
  autoRetain: true,
};

test('inherit preserves OMP backend, scope and auto flags', () => {
  assert.deepEqual(resolveMemoryPolicy(inherited), {
    backend: 'mnemopi',
    source: 'omp',
    policy: 'inherit',
    scope: 'per-project-tagged',
    autoRecall: true,
    autoRetain: true,
  });
  assert.deepEqual(resolveMemoryPolicy(inherited, { autoRecall: false, autoRetain: true }), {
    backend: 'mnemopi',
    source: 'omp',
    policy: 'inherit',
    scope: 'per-project-tagged',
    autoRecall: false,
    autoRetain: true,
  });
});

test('workspace selectors map to documented OMP values', () => {
  assert.deepEqual(resolveMemoryPolicy(inherited, { policy: 'off' }), {
    backend: 'off',
    source: 'workspace',
    policy: 'off',
  });
  assert.deepEqual(resolveMemoryPolicy(inherited, { policy: 'project' }), {
    backend: 'mnemopi',
    source: 'workspace',
    policy: 'project',
    scope: 'per-project',
    autoRecall: true,
    autoRetain: true,
  });
  assert.deepEqual(resolveMemoryPolicy(inherited, { policy: 'project-shared' }), {
    backend: 'mnemopi',
    source: 'workspace',
    policy: 'project-shared',
    scope: 'per-project-tagged',
    autoRecall: true,
    autoRetain: true,
  });
  assert.deepEqual(resolveMemoryPolicy(inherited, { policy: 'profile-shared' }), {
    backend: 'mnemopi',
    source: 'workspace',
    policy: 'profile-shared',
    scope: 'global',
    autoRecall: true,
    autoRetain: true,
  });
  assert.deepEqual(resolveMemoryPolicy(inherited, { policy: 'local-files' }), {
    backend: 'local',
    source: 'workspace',
    policy: 'local-files',
  });
});

test('workspace policy overrides auto flags and ignores malformed values', () => {
  assert.deepEqual(
    resolveMemoryPolicy(inherited, {
      policy: 'profile-shared',
      autoRecall: false,
      autoRetain: false,
    }),
    {
      backend: 'mnemopi',
      source: 'workspace',
      policy: 'profile-shared',
      scope: 'global',
      autoRecall: false,
      autoRetain: false,
    },
  );
  assert.equal(resolveMemoryPolicy(inherited, { policy: 'unknown' }).policy, 'inherit');
  assert.equal(resolveMemoryPolicy({ backend: '' }).source, 'default');
  assert.equal(resolveMemoryPolicy(inherited, { autoRecall: 'yes' }).autoRecall, true);
});
