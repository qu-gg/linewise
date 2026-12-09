import { ClientApp, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { exchangeMemory } from '../dist/memory-client.js';
import { MutationBroker } from '../dist/mutations.js';

const directory = await mkdtemp(join(tmpdir(), 'mem03-'));
const artifacts = join(directory, 'private');
const control = join(directory, 'control');
await mkdir(artifacts, { recursive: true, mode: 0o700 });
await mkdir(control, { recursive: true, mode: 0o700 });
const config = join(directory, 'config.json');
await writeFile(
  config,
  JSON.stringify({
    tools: { xdev: false, approvalMode: 'write', approval: { task: 'allow' } },
    bash: { direnv: 'off', autoBackground: { enabled: false } },
    memory: { backend: 'mnemopi' },
    mnemopi: {
      dbPath: join(directory, 'memory', 'mnemopi.db'),
      noEmbeddings: true,
      llmMode: 'none',
      scoping: 'per-project',
    },
  }),
  { mode: 0o600 },
);
const fileCalls = [];
const brokerAbort = new AbortController();
const broker = new MutationBroker(
  join(artifacts, 'mutations'),
  async (mutation) => {
    if (mutation.op === 'memory') return 'approved';
    throw new Error(`Unexpected mutation during memory inspector probe: ${mutation.op}`);
  },
  brokerAbort.signal,
);

const child = spawn(
  process.env.OMP_EXECUTABLE || 'omp',
  [
    'acp',
    '--config',
    config,
    '--no-extensions',
    '--extension',
    fileURLToPath(new URL('../dist/omp-guard.js', import.meta.url)),
    '--extension',
    fileURLToPath(new URL('./memory-fixture.mjs', import.meta.url)),
    '--tools',
    'read,write,todo,retain,recall,memory_edit,edit,bash,task,grep,glob',
    '--no-title',
    '--no-lsp',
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
      VS_OMP_ARTIFACTS_ROOT: artifacts,
      VS_OMP_MEMORY_DIR: control,
      VS_OMP_MEMORY_EVIDENCE: join(directory, 'evidence.jsonl'),
    },
  },
);
let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
const exited = once(child, 'exit');
let commandsReady;
const commands = new Promise((resolve) => {
  commandsReady = resolve;
});
const connection = new ClientApp()
  .onNotification('session/update', async ({ params }) => {
    if (params.update.sessionUpdate === 'available_commands_update') commandsReady();
  })
  .onRequest('session/request_permission', async ({ params }) => {
    const once = params.options.find((option) => option.kind === 'allow_once');
    return {
      outcome: once ? { outcome: 'selected', optionId: once.optionId } : { outcome: 'cancelled' },
    };
  })
  .onRequest('fs/read_text_file', async ({ params }) => {
    fileCalls.push(params.path);
    return { content: await readFile(params.path, 'utf8') };
  })
  .onRequest('fs/write_text_file', async ({ params }) => {
    await writeFile(params.path, params.content);
    return {};
  })
  .onRequest('*', async () => {
    throw new Error('Disabled client operation.');
  })
  .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
const deadline = setTimeout(() => child.kill('SIGKILL'), 60_000);
const send = (sessionId) => (text) =>
  connection.agent.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text }],
  });
try {
  await connection.agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: 'mem03-probe', version: '0.0.1' },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
  });
  const session = await connection.agent.request('session/new', {
    cwd: directory,
    mcpServers: [],
  });
  await commands;
  await broker.start();
  const sessionId = session.sessionId;
  const prompt = send(sessionId);
  await connection.agent.request('session/set_config_option', {
    sessionId,
    configId: 'model',
    value: 'mem02-fixture/memory',
  });
  await prompt('MEM02_ROUNDTRIP');

  const status = await exchangeMemory(control, prompt, sessionId, { action: 'status' });
  assert.equal(status.kind, 'status');
  assert.equal(status.kind === 'status' ? status.status.backend : '', 'mnemopi');
  assert.equal(status.kind === 'status' ? status.status.searchable : false, true);

  const found = await exchangeMemory(control, prompt, sessionId, {
    action: 'search',
    query: 'MEM02PROBE START-MEM02',
  });
  assert.equal(found.kind, 'search');
  const id = found.kind === 'search' ? found.items[0]?.id : undefined;
  assert.ok(id, 'search must return the retained memory id');

  const full = await exchangeMemory(control, prompt, sessionId, {
    action: 'inspect',
    memoryId: id,
  });
  assert.equal(full.kind, 'inspect');
  assert.equal(
    full.kind === 'inspect' ? full.item.content.includes('TAIL-MEM02-UPDATED') : false,
    true,
  );

  await assert.rejects(
    exchangeMemory(control, prompt, 'stale-session', { action: 'status' }),
    /stale session/,
  );
  await assert.rejects(
    exchangeMemory(control, prompt, sessionId, { action: 'local' }),
    /memory\.backend=local/,
  );

  const forgot = await exchangeMemory(control, prompt, sessionId, {
    action: 'forget',
    memoryId: id,
  });
  assert.equal(forgot.kind === 'mutation' ? forgot.mutation.status : '', 'deleted');
  const empty = await exchangeMemory(control, prompt, sessionId, {
    action: 'search',
    query: 'MEM02PROBE START-MEM02',
  });
  assert.equal(empty.kind === 'search' ? empty.items.length : -1, 0);

  const cleared = await prompt('/memory clear');
  assert.equal(cleared.stopReason, 'end_turn');
  const after = await exchangeMemory(control, prompt, sessionId, { action: 'status' });
  assert.equal(after.kind === 'status' ? after.status.workingCount : -1, 0);
  assert.deepEqual(fileCalls, [], 'memory inspection must not request workspace files');
  console.log(
    'PASS: memory bridge searched, inspected, forgot and cleared the active scoped store without a model turn.',
  );
} catch (error) {
  console.error(stderr);
  throw error;
} finally {
  clearTimeout(deadline);
  child.stdin.end();
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
  if (child.exitCode === null) child.kill('SIGKILL');
  await broker.close();
  brokerAbort.abort();
}
