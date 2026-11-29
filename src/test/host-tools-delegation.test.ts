import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fixture } from './vscode-fixture.js';
import { setup } from './host-tools-setup.js';

test('host auto-approves validated read-only delegation without a second dialog', async (context) => {
  const { tools, scope } = await setup(context);
  tools.begin(scope);
  const before = fixture.warnings.length;
  const id = randomUUID();
  const request = {
    sessionId: scope.sessionId,
    toolCall: {
      toolCallId: id,
      rawInput: { agent: 'scout', task: 'inspect', solutionSpace: 'open' },
    },
    options: [{ kind: 'allow_once' as const, optionId: 'once', name: 'Allow Once' }],
  };
  assert.deepEqual((await tools.permission(request)).outcome, {
    outcome: 'selected',
    optionId: 'once',
  });
  assert.equal(fixture.warnings.length, before);
});
