import assert from 'node:assert/strict';
import test from 'node:test';
import { SaveDebouncer } from '../save-debouncer.js';

test('save debouncer coalesces a burst into one flush', async () => {
  let saves = 0;
  const debouncer = new SaveDebouncer(async () => {
    saves += 1;
  }, 10);
  for (let index = 0; index < 10; index++) debouncer.schedule();
  await debouncer.flush();
  assert.equal(saves, 1);
});

test('save debouncer writes once after the delay and retries after failure', async () => {
  let saves = 0;
  let fail = true;
  const errors: unknown[] = [];
  const debouncer = new SaveDebouncer(
    async () => {
      saves += 1;
      if (fail) {
        fail = false;
        throw new Error('fixture save failure');
      }
    },
    10,
    (error) => errors.push(error),
  );
  debouncer.schedule();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(saves, 1);
  assert.equal(errors.length, 1);
  debouncer.schedule();
  await debouncer.flush();
  assert.equal(saves, 2);
});
