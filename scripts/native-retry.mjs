import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, cp, mkdir } from 'node:fs/promises';
import path from 'node:path';

// Only readiness/timeout failures are retried. Product assertions never are.
export const FLAKE_PATTERNS = [
  /TimeoutError/,
  /waitForFunction: Timeout/,
  /waitForSelector: Timeout/,
  /Native UI signal missing/,
  /Native UI window exited early/,
  /Target page, context or browser has been closed/,
  /Timed out after \d+ms/,
  /Production terminal fixture deadline/,
  /Timeout \d+ms exceeded/,
  /Frame was detached/,
];

const RETRY_ATTEMPTS = new Map([
  ['scripts/terminal-lifecycle.mjs', 2],
  ['scripts/test-extension.mjs', 4],
]);

export function retryAttempts(script) {
  return RETRY_ATTEMPTS.get(script) ?? 1;
}

export function isRetryableFailure(text) {
  return FLAKE_PATTERNS.some((pattern) => pattern.test(text));
}

export function retryDecision({ script, attempt, code, text, attempts = retryAttempts(script) }) {
  assert.ok(attempt >= 1 && attempt <= attempts);
  if (code === 0) return 'passed';
  return attempt < attempts && isRetryableFailure(text) ? 'retry' : 'failed';
}

export function evidencePaths(text) {
  const paths = [];
  const pattern = /(?:Retained failed[^\n]*?|evidence:)\s*(\/[^\s)]+)/gi;
  for (const match of text.matchAll(pattern)) paths.push(match[1]);
  return [...new Set(paths)];
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function archiveEvidence(script, attempt, text, root = 'reports/flakes') {
  const slug = path.basename(script, '.mjs');
  const directory = path.resolve(
    root,
    `${slug}-${new Date().toISOString().replaceAll(':', '-')}-attempt-${attempt}`,
  );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const report = path.resolve('reports', slug);
  if (await exists(report))
    await cp(report, path.join(directory, 'reports', slug), { recursive: true });
  for (const source of evidencePaths(text)) {
    if (!(await exists(source))) continue;
    await cp(source, path.join(directory, 'retained', path.basename(source)), { recursive: true });
  }
  return directory;
}

function spawnTee(script, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let text = '';
    const capture = (chunk) => {
      text = (text + chunk.toString()).slice(-256 * 1024);
    };
    child.stdout.on('data', (chunk) => {
      capture(chunk);
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      capture(chunk);
      process.stderr.write(chunk);
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code: code ?? 1, signal, text }));
  });
}

export async function runNativeDriver(script, args = [], { env = process.env } = {}) {
  const attempts = retryAttempts(script);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = await spawnTee(script, args, env);
    const decision = retryDecision({
      script,
      attempt,
      code: result.code,
      text: result.text,
      attempts,
    });
    if (decision === 'passed') return;
    if (decision === 'failed') {
      console.error(`Native driver failed: ${script} (${result.signal ?? result.code})`);
      process.exit(result.code);
    }
    const evidence = await archiveEvidence(script, attempt, result.text);
    console.log(
      `Native driver retry: ${script} attempt ${attempt + 1}/${attempts} after a timeout-class failure; first-attempt evidence: ${evidence}`,
    );
  }
  assert.fail('Native driver retry exhausted');
}
