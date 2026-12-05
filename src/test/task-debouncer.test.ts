import assert from 'node:assert/strict';
import test from 'node:test';
import { TaskDebouncer } from '../task-debouncer.js';

test('task debouncer coalesces a burst into one run', async () => {
  let runs = 0;
  const debouncer = new TaskDebouncer(async () => {
    runs += 1;
  }, 10);
  for (let index = 0; index < 10; index++) debouncer.schedule();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(runs, 1);
});

test('task debouncer clears a scheduled timer for an immediate run', async () => {
  let runs = 0;
  const debouncer = new TaskDebouncer(async () => {
    runs += 1;
  }, 10);
  debouncer.schedule();
  await debouncer.run();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(runs, 1);
});

test('task debouncer queues another run after a burst during execution', async () => {
  let runs = 0;
  let release!: () => void;
  const debouncer = new TaskDebouncer(async () => {
    runs += 1;
    if (runs === 1) await new Promise<void>((resolve) => (release = resolve));
  }, 10);
  const first = debouncer.run();
  await new Promise((resolve) => setImmediate(resolve));
  const queued = debouncer.run();
  release();
  await Promise.all([first, queued]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(runs, 2);
});

test('task debouncer reports scheduled task failures once', async () => {
  const errors: unknown[] = [];
  const debouncer = new TaskDebouncer(
    async () => {
      throw new Error('fixture refresh failure');
    },
    10,
    (error) => errors.push(error),
  );
  debouncer.schedule();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(errors.length, 1);
});
