import assert from 'node:assert/strict';
import test from 'node:test';
import { HostTools, setup } from './host-tools-setup.js';

test('host elicitation routes single-value forms through the question owner', async (context) => {
  const { scope } = await setup(context);
  const asked: unknown[] = [];
  const tools = new HostTools(
    { normalize: async (_target, content) => content },
    { read: async () => '', write: async () => {} },
    undefined,
    async () => false,
    async (request, _signal, valid, toolCallId) => {
      asked.push({ request, toolCallId });
      assert.equal(valid(), true);
      return JSON.stringify({
        status: 'answered',
        answers: { [request.questions[0]!.header]: { selected: ['Approve'] } },
      });
    },
  );
  await tools.run(scope, async () => {
    const response = await tools.elicit({
      mode: 'form',
      sessionId: scope.sessionId,
      message: 'Approve plan?',
      requestedSchema: {
        type: 'object',
        properties: { value: { type: 'string', enum: ['Approve', 'Refine plan'] } },
        required: ['value'],
      },
    } as Parameters<typeof tools.elicit>[0]);
    assert.deepEqual(response, { action: 'accept', content: { value: 'Approve' } });
    assert.equal((asked[0] as { toolCallId?: string }).toolCallId, undefined);
  });
});
