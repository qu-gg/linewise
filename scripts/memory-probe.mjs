import { ClientApp, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { MutationBroker } from '../dist/mutations.js';

const directory = await mkdtemp(join(tmpdir(), 'mem02-'));
const artifacts = join(directory, 'private');
await mkdir(artifacts, { recursive: true, mode: 0o700 });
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
const evidenceFile = join(directory, 'evidence.jsonl');
const fileCalls = [];
const brokerAbort = new AbortController();
const broker = new MutationBroker(
  join(artifacts, 'mutations'),
  async (mutation) => {
    if (mutation.op === 'memory') return 'approved';
    throw new Error(`Unexpected mutation during memory probe: ${mutation.op}`);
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
      VS_OMP_MEMORY_EVIDENCE: evidenceFile,
    },
  },
);
let stderr = '';
child.stderr.on('data', (chunk) => {
  stderr += chunk;
});
const exited = once(child, 'exit');
let response = '';
let commandsReady;
const commands = new Promise((resolve) => {
  commandsReady = resolve;
});
const connection = new ClientApp()
  .onNotification('session/update', async ({ params }) => {
    if (params.update.sessionUpdate === 'available_commands_update') commandsReady();
    if (
      params.update.sessionUpdate === 'agent_message_chunk' &&
      params.update.content.type === 'text'
    )
      response += params.update.content.text;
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
    fileCalls.push(`write:${params.path}`);
    await writeFile(params.path, params.content);
    return {};
  })
  .onRequest('*', async () => {
    throw new Error('Disabled client operation.');
  })
  .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)));
const deadline = setTimeout(() => child.kill('SIGKILL'), 60_000);
try {
  await connection.agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientInfo: { name: 'mem02-probe', version: '0.0.1' },
    clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
  });
  const session = await connection.agent.request('session/new', {
    cwd: directory,
    mcpServers: [],
  });
  await commands;
  await broker.start();
  await connection.agent.request('session/set_config_option', {
    sessionId: session.sessionId,
    configId: 'model',
    value: 'mem02-fixture/memory',
  });
  const result = await connection.agent.request('session/prompt', {
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: 'MEM02_ROUNDTRIP' }],
  });
  assert.equal(result.stopReason, 'end_turn');
  assert.match(response, /MEM02_PASS/);
  const evidence = (await readFile(evidenceFile, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const stage = (name) => evidence.find((entry) => entry.stage === name);
  assert.equal(stage('recall').clipped, true, 'recall must clip the long preview');
  assert.equal(stage('recall').tail, false, 'recall must clip the unseen tail');
  assert.equal(stage('full').tail, true, 'full read must keep content beyond the preview');
  assert.ok(stage('full').length > stage('recall').previewLength);
  assert.equal(stage('updated').tail, true, 'update from the full row must keep the tail');
  assert.equal(stage('unknown-id').error, true);
  assert.match(stage('unknown-id').text, /not found in the calling session/);
  assert.equal(stage('mnemopi-root').error, true);
  assert.match(stage('mnemopi-root').text, /memory\.backend=local/);
  assert.equal(stage('malformed').error, true);
  assert.match(stage('malformed').text, /namespace/);
  assert.deepEqual(fileCalls, [], 'memory:// must not request workspace files');
  console.log(
    'PASS: memory://<id> returned the full row, a memory_edit update kept the unseen tail, and refusals are explicit.',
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
