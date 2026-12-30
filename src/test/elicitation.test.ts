import assert from 'node:assert/strict';
import test from 'node:test';
import type { CreateElicitationRequest } from '@agentclientprotocol/sdk';
import { answerElicitation, elicitFromHost, planElicitation } from '../elicitation.js';

function request(
  properties: Record<string, unknown>,
  message = 'Choose an option',
): CreateElicitationRequest {
  return {
    mode: 'form',
    sessionId: 'session',
    message,
    requestedSchema: { type: 'object', properties, required: ['value'] },
  } as unknown as CreateElicitationRequest;
}

function answer(
  plan: NonNullable<ReturnType<typeof planElicitation>>,
  header: string,
  value: object,
) {
  return answerElicitation(
    plan,
    JSON.stringify({ status: 'answered', answers: { [header]: value } }),
  );
}

test('plan approval maps a single select schema and accepts only the chosen value', () => {
  const plan = planElicitation(
    request(
      { value: { type: 'string', title: 'Plan', enum: ['Approve', 'Refine plan'] } },
      'Approve plan?',
    ),
  );
  assert.ok(plan);
  assert.equal(plan.question.questions[0]!.header, 'Plan');
  assert.deepEqual(
    plan.question.questions[0]!.options?.map((option) => option.label),
    ['Approve', 'Refine plan'],
  );
  assert.deepEqual(answer(plan, 'Plan', { selected: ['Approve'] }), {
    action: 'accept',
    content: { value: 'Approve' },
  });
  assert.deepEqual(answer(plan, 'Plan', { selected: ['Other'] }), { action: 'cancel' });
  assert.deepEqual(answerElicitation(plan, 'not-json'), { action: 'cancel' });
  assert.deepEqual(answerElicitation(plan, '{"status":"cancelled"}'), { action: 'cancel' });
});

test('oneOf labels map back to their values and invalid choices fail closed', () => {
  const plan = planElicitation(
    request({
      value: {
        type: 'string',
        oneOf: [{ const: 'a', title: 'Alpha' }, { value: 'b' }],
      },
    }),
  );
  assert.ok(plan);
  assert.deepEqual(answer(plan, 'Confirmation', { selected: ['Alpha'] }), {
    action: 'accept',
    content: { value: 'a' },
  });
  const invalid = planElicitation(request({ value: { type: 'string', enum: ['same', 'same'] } }));
  assert.equal(invalid, undefined);
  assert.equal(planElicitation(request({})), undefined);
  assert.equal(
    planElicitation(request({ a: { type: 'string' }, b: { type: 'string' } })),
    undefined,
  );
  assert.equal(
    planElicitation({
      mode: 'url',
      sessionId: 'session',
      message: 'x',
      elicitationId: 'e',
      url: 'https://x',
    } as CreateElicitationRequest),
    undefined,
  );
});

test('boolean, string, integer and number forms return validated values', () => {
  const boolean = planElicitation(request({ value: { type: 'boolean' } }))!;
  assert.deepEqual(answer(boolean, 'Confirmation', { selected: ['Yes'] }), {
    action: 'accept',
    content: { value: true },
  });
  assert.deepEqual(answer(boolean, 'Confirmation', { selected: ['No'] }), {
    action: 'accept',
    content: { value: false },
  });
  assert.deepEqual(answer(boolean, 'Confirmation', { selected: ['Maybe'] }), { action: 'cancel' });

  const text = planElicitation(request({ value: { type: 'string' } }))!;
  assert.equal(text.question.questions[0]!.allowFreeformInput, true);
  assert.deepEqual(answer(text, 'Confirmation', { selected: [], freeText: 'hello' }), {
    action: 'accept',
    content: { value: 'hello' },
  });

  const integer = planElicitation(request({ value: { type: 'integer', minimum: 1, maximum: 3 } }))!;
  assert.deepEqual(answer(integer, 'Confirmation', { freeText: '2' }), {
    action: 'accept',
    content: { value: 2 },
  });
  assert.deepEqual(answer(integer, 'Confirmation', { freeText: '2.5' }), { action: 'cancel' });
  assert.deepEqual(answer(integer, 'Confirmation', { freeText: '9' }), { action: 'cancel' });
  assert.equal(planElicitation(request({ value: { type: 'array' } })), undefined);
});

test('host elicitation uses the active scope and binds the tool call id', async () => {
  const signal = new AbortController().signal;
  const scope = { sessionId: 'session', signal };
  let asked = false;
  const response = await elicitFromHost(
    () => scope,
    async (question, _signal, valid, toolCallId) => {
      assert.equal(question.questions[0]!.header, 'Confirm');
      assert.equal(valid(), true);
      assert.equal(toolCallId, 'tool-call');
      asked = true;
      return JSON.stringify({ status: 'answered', answers: { Confirm: { selected: ['Yes'] } } });
    },
    {
      ...request({ value: { type: 'boolean', title: 'Confirm' } }),
      toolCallId: 'tool-call',
    } as unknown as CreateElicitationRequest,
  );
  assert.equal(asked, true);
  assert.deepEqual(response, { action: 'accept', content: { value: true } });

  const cancelled = await elicitFromHost(
    () => scope,
    async () => JSON.stringify({ status: 'cancelled' }),
    request({ value: { type: 'string', enum: ['A'] } }, ''),
  );
  assert.deepEqual(cancelled, { action: 'cancel' });
  const unsupported = await elicitFromHost(
    () => scope,
    async () => JSON.stringify({ status: 'cancelled' }),
    { mode: 'not-form', sessionId: 'session', message: 'x' } as CreateElicitationRequest,
  );
  assert.deepEqual(unsupported, { action: 'cancel' });
});
