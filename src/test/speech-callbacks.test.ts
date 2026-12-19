import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverDictation, reportDictationError } from '../speech-callbacks.js';

test('dictation delivery only reaches the owner that requested it', () => {
  const posted: string[] = [];
  const post = (message: { text: string; sessionId: string }) => posted.push(message.sessionId);
  deliverDictation('session-a', 'hello', 'session-a', post);
  deliverDictation('session-a', 'hello', 'session-b', post);
  assert.deepEqual(posted, ['session-a']);
});

test('dictation errors are logged and surfaced through the host action path', async () => {
  const logged: string[] = [];
  let failure: Error | undefined;
  reportDictationError(
    new Error('microphone failed'),
    (line) => logged.push(line),
    (action) => {
      void action().catch((error) => {
        failure = error as Error;
      });
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(logged, ['Local dictation failed: microphone failed']);
  assert.equal(failure?.message, 'microphone failed');
});
