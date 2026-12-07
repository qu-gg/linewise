import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryReadRequest } from '../memory-read.js';

test('memory read targets are admitted without treating them as files', () => {
  assert.deepEqual(memoryReadRequest('memory://root'), { namespace: 'root' });
  assert.deepEqual(memoryReadRequest('memory://root/MEMORY.md'), { namespace: 'root' });
  assert.deepEqual(memoryReadRequest('memory://root/learned.md:1-20'), { namespace: 'root' });
  assert.deepEqual(memoryReadRequest('memory://root/skills/demo/SKILL.md'), {
    namespace: 'root',
  });
  assert.deepEqual(memoryReadRequest('memory://01297676fea28594'), {
    namespace: '01297676fea28594',
  });
  assert.deepEqual(memoryReadRequest('MEMORY://ROOT/MEMORY.md'), { namespace: 'ROOT' });
  assert.equal(memoryReadRequest('src/file-policy.ts'), undefined);
  assert.equal(memoryReadRequest('agent://scout'), undefined);
  assert.equal(memoryReadRequest(undefined), undefined);
});

test('memory reads refuse unbounded, credentialed, query and traversal forms', () => {
  for (const target of [
    'memory://',
    'memory:///root',
    'memory://root?mode=raw',
    'memory://root#fragment',
    'memory://user@root',
    'memory://root/../MEMORY.md',
    'memory://root/..',
    'memory://root/MEMORY.md\\..\\secret',
    'memory://root full',
    `memory://${'a'.repeat(4096)}`,
  ])
    assert.throws(() => memoryReadRequest(target), /Memory reads|bounded memory/, target);
});
