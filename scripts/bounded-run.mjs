import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Agent shell calls have no default deadline. Detached terminal fixtures under
// src/test inherit stdio, so piping a runner into `tail` can block forever after
// the runner exits. This wrapper captures child output in a private file (never
// the caller's pipe), enforces a deadline, and prints a bounded tail.

const MAX_OUTPUT_BYTES = 256 * 1024;
const KILL_GRACE_MS = 3000;

function usage(message) {
  if (message) console.error(`bounded-run: ${message}`);
  console.error('usage: node scripts/bounded-run.mjs [--timeout seconds] -- command [args...]');
  process.exit(2);
}

function parseTimeout(argv) {
  const index = argv.indexOf('--timeout');
  if (index < 0) return { timeoutSeconds: 300, argv };
  const value = Number(argv[index + 1]);
  if (!Number.isFinite(value) || value <= 0) usage('--timeout needs a positive number of seconds');
  return { timeoutSeconds: value, argv: [...argv.slice(0, index), ...argv.slice(index + 2)] };
}

const { timeoutSeconds, argv } = parseTimeout(process.argv.slice(2));
const separator = argv.indexOf('--');
if (separator < 0 || separator === argv.length - 1) usage('missing -- before the command');
const command = argv[separator + 1];
const args = argv.slice(separator + 2);

const directory = await mkdtemp(path.join(tmpdir(), 'bounded-run-'));
const log = path.join(directory, 'output.log');
const descriptor = openSync(log, 'w', 0o600);
const executable = process.platform === 'win32' && command === 'npm' ? 'npm.cmd' : command;
const started = Date.now();

let timedOut = false;
let exitCode = 1;
let signal;
let child;

function terminate(signalName) {
  if (!child?.pid) return;
  try {
    process.kill(-child.pid, signalName);
  } catch {
    try {
      child.kill(signalName);
    } catch {
      // The process already exited.
    }
  }
}

process.on('SIGINT', () => terminate('SIGINT'));
process.on('SIGTERM', () => terminate('SIGTERM'));

try {
  child = spawn(executable, args, {
    detached: true,
    stdio: ['ignore', descriptor, descriptor],
  });
  closeSync(descriptor);

  const timer = setTimeout(() => {
    timedOut = true;
    terminate('SIGTERM');
    setTimeout(() => terminate('SIGKILL'), KILL_GRACE_MS).unref();
  }, timeoutSeconds * 1000);
  timer.unref();

  const outcome = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, reason) => resolve({ code, signal: reason }));
  });
  clearTimeout(timer);
  if (timedOut) {
    exitCode = 124;
    signal = outcome.signal ?? 'SIGKILL';
  } else {
    exitCode = outcome.code ?? 1;
    signal = outcome.signal;
  }
} catch (error) {
  console.error(`bounded-run: could not start ${command}: ${error.message}`);
  exitCode = 127;
} finally {
  // Let a SIGKILLed group settle before reading the final output.
  if (timedOut) await delay(50);
  let output = '';
  try {
    output = await readFile(log, 'utf8');
  } catch {
    // No output was captured.
  }
  const trimmed = Buffer.from(output);
  const bounded =
    trimmed.length > MAX_OUTPUT_BYTES
      ? trimmed.subarray(trimmed.length - MAX_OUTPUT_BYTES)
      : trimmed;
  if (bounded.length) process.stdout.write(bounded);
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  if (timedOut)
    console.error(
      `bounded-run: TIMEOUT after ${timeoutSeconds}s (${signal}); killed process group; exit 124`,
    );
  else
    console.error(`bounded-run: exit ${exitCode}${signal ? ` (${signal})` : ''} after ${elapsed}s`);
  await rm(directory, { recursive: true, force: true });
  process.exitCode = exitCode;
}
