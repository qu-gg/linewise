import assert from 'node:assert/strict';
import { ClientApp, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Writable } from 'node:stream';

const stopMode = process.argv.includes('--stop');
const directory = await mkdtemp(join(tmpdir(), 'vs-omp-delegation-'));
const report = join(directory, 'delegation-report.json');
const config = join(directory, 'config.json');
await writeFile(
  config,
  JSON.stringify({
    memory: { backend: 'mnemopi' },
    mnemopi: {
      dbPath: join(directory, 'memory', 'mnemopi.db'),
      noEmbeddings: true,
      llmMode: 'none',
      scoping: 'per-project',
    },
    dev: { autoqa: false },
    tools: { xdev: false, approvalMode: 'write', approval: { task: 'allow' } },
    launch: { enabled: false },
  }),
  { mode: 0o600 },
);
await writeFile(join(directory, 'child-input.txt'), 'CHILD_SENTINEL\n', { mode: 0o600 });
const child = spawn(
  process.env.OMP_EXECUTABLE || 'omp',
  [
    'acp',
    '--config',
    config,
    '--no-extensions',
    '--no-title',
    '--extension',
    fileURLToPath(new URL('../dist/omp-guard.js', import.meta.url)),
    '--extension',
    fileURLToPath(new URL('../dist/omp-agents', import.meta.url)),
    '--extension',
    fileURLToPath(new URL('./delegation-fixture.mjs', import.meta.url)),
    '--session-dir',
    join(directory, 'sessions'),
    '--approval-mode',
    'write',
  ],
  {
    cwd: directory,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      VS_OMP_DELEGATION_REPORT: report,
      VS_OMP_ARTIFACTS_ROOT: join(directory, 'private'),
      ...(stopMode ? { VS_OMP_DELEGATION_STOP: '1' } : {}),
    },
  },
);
const exited = once(child, 'exit');
let stderr = '';
child.stderr.on('data', (chunk) => (stderr += chunk));
const deadline = setTimeout(() => child.kill('SIGKILL'), 60_000);
try {
  const connection = new ClientApp()
    .onNotification('session/update', () => {})
    .onRequest('session/request_permission', ({ params }) => {
      console.error('PERMISSION', JSON.stringify(params));
      const once = params.options.find((option) => option.kind === 'allow_once');
      return {
        outcome: once ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' },
      };
    })
    .onRequest('fs/read_text_file', async ({ params }) => ({
      content: await readFile(params.path, 'utf8'),
    }))
    .onRequest('fs/write_text_file', async ({ params }) => {
      await writeFile(params.path, params.content);
      return {};
    })
    .onRequest('terminal/create', () => {
      throw new Error('Child fixture must not create a terminal.');
    })
    .onRequest('*', () => {
      throw new Error('Unexpected ACP request in child fixture.');
    })
    .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
  await connection.agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: 'vs-omp-delegation-fixture', version: '0.0.1' },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
  });
  const session = await connection.agent.request('session/new', { cwd: directory, mcpServers: [] });
  await connection.agent.request('session/set_config_option', {
    sessionId: session.sessionId,
    configId: 'model',
    value: 'vs-omp-fixture/history',
  });
  const prompt = connection.agent.request('session/prompt', {
    sessionId: session.sessionId,
    prompt: [
      { type: 'text', text: stopMode ? 'DELEGATION_STOP_FIXTURE' : 'DELEGATION_CHILD_FIXTURE' },
    ],
  });
  if (stopMode) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await connection.agent.notify('session/cancel', { sessionId: session.sessionId });
  }
  const result = await prompt;
  const records = (await readFile(report, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  console.error(
    'DELEGATION_SUMMARY',
    JSON.stringify(
      records.map((record) => ({
        phase: record.phase,
        parent: record.parentSessions,
        child: record.childSessions,
        activeTools: record.activeTools,
        toolCalls: record.toolCalls,
        toolResults: record.toolResults,
        executions: record.executions,
        contextResults: record.contextResults,
      })),
    ),
  );
  const summary = JSON.stringify(
    records.map((record) => ({
      phase: record.phase,
      parent: record.parentSessions,
      child: record.childSessions,
    })),
  );
  if (stopMode) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const stopped = (await readFile(report, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const stoppedSummary = JSON.stringify(
      stopped.map((record) => ({ phase: record.phase, aborted: record.childAborted })),
    );
    assert.equal(result.stopReason, 'cancelled', JSON.stringify(result));
    assert.ok(stopped.filter((record) => record.childAborted === true).length >= 2, stoppedSummary);
    assert.ok(
      !stopped.some((record) =>
        record.executions?.some((execution) => execution.child && execution.toolName !== 'task'),
      ),
      stoppedSummary,
    );
    console.log('PASS: parent Stop aborted the delayed native child fixture.');
  } else {
    assert.ok(
      records.some((record) => record.parentSessions === 1),
      summary,
    );
    assert.ok(
      records.some((record) => record.childSessions === 1),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.activeTools?.some(
          (entry) =>
            entry.child &&
            ['read', 'grep', 'glob'].every((tool) => entry.tools.includes(tool)) &&
            !entry.tools.includes('report_issue'),
        ),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.toolCalls?.some((call) => !call.child && call.toolName === 'task'),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        ['read', 'grep', 'glob'].every((name) =>
          record.executions?.some((execution) => execution.child && execution.toolName === name),
        ),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.contextResults?.some((result) => result.toolName === 'read' && !result.isError),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.contextResults?.some(
          (result) =>
            result.toolName === 'read' && result.isError && /workspace root/.test(result.text),
        ),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.contextResults?.some(
          (result) =>
            result.toolName === 'read' &&
            result.isError &&
            /internal session artifacts/.test(result.text),
        ),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.contextResults?.some((result) => result.toolName === 'write' && !result.isError),
      ),
      summary,
    );
    assert.equal(await readFile(join(directory, 'child-output.txt'), 'utf8'), 'mutation');
    const taskResult = records
      .flatMap((record) => record.toolResults ?? [])
      .find((result) => result.toolName === 'task' && !result.child);
    assert.equal(taskResult?.details?.results?.length, 1, JSON.stringify(taskResult));
    assert.ok(taskResult.details.results[0].usage, JSON.stringify(taskResult));
    assert.ok(
      records.some((record) =>
        record.contextResults?.some(
          (result) => result.toolName === 'task' && /Delegated child usage/.test(result.text),
        ),
      ),
      summary,
    );
    assert.ok(
      records.some((record) =>
        record.toolResults?.some((result) => result.toolName === 'task' && !result.isError),
      ),
      summary,
    );
    console.log(
      'PASS: native child fixture ran read/grep/glob and queued its parent-reviewed write.',
    );
  }
} finally {
  clearTimeout(deadline);
  child.kill('SIGTERM');
  await exited;
  if (stderr.includes('Error')) console.error(stderr);
  await rm(directory, { recursive: true, force: true });
}
