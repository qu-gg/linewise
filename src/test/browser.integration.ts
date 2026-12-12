import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { OwnedBrowser } from '../browser.js';

const html = `<!doctype html><html><head><title>Owned Browser Fixture</title></head><body>
<h1>Owned browser fixture</h1><div id="editor" contenteditable="true">Editable text</div><form id="form"><label>Name <input id="name"></label>
<select id="mode"><option value="one">One</option><option value="two">Two</option></select>
<button id="submit">Record</button></form><p id="result">Waiting</p>
<input id="password" type="password" value="NEVER_EXPOSE_PASSWORD_VALUE">
<button class="ambiguous">First</button><button class="ambiguous">Second</button>
<button id="disabled" disabled>Wait</button><button id="hidden" style="display:none">Hidden</button><a id="next" href="/second">Next</a>
<button id="popup" onclick="window.open('/popup')">Popup</button>
<button id="error" onclick="console.error('bounded fixture error')">Error</button>
<script>document.getElementById('form').onsubmit = event => {
event.preventDefault();document.getElementById('result').textContent = document.getElementById('name').value + ':' + document.getElementById('mode').value;
};console.log('owned fixture ready');</script></body></html>`;

const pickHtml = `<!doctype html><title>Pick Fixture</title><button id="pick-target" style="position:fixed;inset:0;width:400px;height:300px" aria-label="Pick target">Pick me</button>`;
const passwordHtml = `<!doctype html><title>Password Fixture</title><input id="password-target" type="password" style="position:fixed;inset:0;width:400px;height:300px" value="NEVER_EXPOSE_PASSWORD_VALUE">`;

const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end(
    request.url === '/second'
      ? '<!doctype html><title>Second</title><h1>Second page</h1>'
      : request.url === '/pick'
        ? pickHtml
        : request.url === '/password'
          ? passwordHtml
          : html,
  );
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
assert.ok(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/`;
const abort = new AbortController();
let approvals = 0;
const browser = new OwnedBrowser({
  signal: abort.signal,
  executablePath: process.env.VS_OMP_BROWSER_EXECUTABLE || '/opt/brave.com/brave/brave',
  approve: async () => {
    approvals++;
    return true;
  },
});
const invoke = async (input: unknown) => JSON.parse(await browser.execute(input));
const watchdog = setTimeout(() => abort.abort(new Error('Native browser test watchdog')), 45000);
try {
  const { pageId } = await invoke({ action: 'open', url });
  const call = (action: string, fields: Record<string, unknown> = {}) =>
    invoke({ action, pageId, ...fields });
  const initial = await call('read');
  assert.ok(initial.text.includes('Owned browser fixture'));
  assert.ok(!JSON.stringify(initial).includes('NEVER_EXPOSE_PASSWORD_VALUE'));
  assert.equal((await invoke({ action: 'pages' })).pages.length, 1);
  await call('click', { selector: '#editor' });
  await browser.interactUser({
    action: 'text',
    pageId,
    revision: 0,
    text: 'typed by user',
  });
  assert.ok((await call('read')).text.includes('typed by user'));
  const accessibility = await browser.accessibility(pageId);
  assert.match(accessibility.text, /button|Name/);
  assert.ok(!accessibility.text.includes('NEVER_EXPOSE_PASSWORD_VALUE'));
  await browser.interactUser({
    action: 'find',
    pageId,
    revision: 0,
    query: 'Owned browser fixture',
    direction: 'first',
  });
  await browser.interactUser({
    action: 'find',
    pageId,
    revision: 0,
    query: '',
    direction: 'stop',
  });
  assert.equal(typeof (await browser.selection(pageId)), 'string');
  await call('fill', { selector: '#name', text: 'Exact owned answer' });
  await call('select', { selector: '#mode', values: ['two'] });
  await call('hover', { selector: '#submit' });
  await call('press', { selector: '#name', key: 'Tab' });
  await call('click', { selector: '#submit' });
  assert.ok((await call('read')).text.includes('Exact owned answer:two'));
  await call('fill', { selector: '#password', text: 'approved-secret' });
  assert.doesNotMatch((await call('read')).text, /approved-secret/);
  await assert.rejects(
    call('click', { selector: '.ambiguous', timeoutMs: 250 }),
    (error: Error) =>
      /matched 2 elements/.test(error.message) &&
      /exactly one/.test(error.message) &&
      /Candidates:/.test(error.message),
  );
  await assert.rejects(
    call('click', { selector: '#hidden', timeoutMs: 300 }),
    (error: Error) => /timed out after 300 ms/.test(error.message) && /hidden/.test(error.message),
  );
  await assert.rejects(
    call('click', { selector: '#disabled', timeoutMs: 300 }),
    (error: Error) =>
      /timed out after 300 ms/.test(error.message) && /disabled/.test(error.message),
  );
  await call('press', { key: 'Tab' });
  assert.ok((await call('read')).text.includes('Owned browser fixture'));
  await call('click', { selector: '#error' });
  assert.ok(
    (await call('console')).messages.some((message: string) =>
      message.includes('bounded fixture error'),
    ),
  );
  await mkdir('reports/owned-browser', { recursive: true, mode: 0o700 });
  for (const width of [420, 1100]) {
    await call('viewport', { width, height: 800 });
    const image = await call('screenshot');
    const bytes = Buffer.from(image.data, 'base64');
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), width);
    await writeFile(`reports/owned-browser/${width}.png`, bytes, { mode: 0o600 });
  }
  const frames: Array<{ mimeType: string; width: number; height: number }> = [];
  const frameStop = await browser.startFrames(pageId, (frame) => {
    if (!frames.length) frames.push(frame);
  });
  for (let attempt = 0; attempt < 100 && !frames.length; attempt++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  await frameStop();
  assert.ok(frames.length, 'Expected a live screencast frame');
  const firstFrame = frames[0]!;
  assert.equal(firstFrame.mimeType, 'image/jpeg');
  assert.ok(firstFrame.width > 1 && firstFrame.height > 1);
  await call('navigate', { url: `${url}pick` });
  const picked = await browser.preview({
    action: 'pick',
    pageId,
    revision: 0,
    x: 20,
    y: 20,
  });
  assert.equal(picked.selector, '#pick-target');
  assert.equal(picked.label, 'Pick target');
  assert.equal(picked.url, `${url}pick`);
  await call('navigate', { url: `${url}password` });
  await assert.rejects(
    browser.preview({ action: 'pick', pageId, revision: 0, x: 20, y: 20 }),
    /Password/,
  );
  await call('navigate', { url });
  await call('click', { selector: '#popup' });
  assert.equal((await invoke({ action: 'pages' })).pages.length, 1);
  await call('navigate', { url: `${url}second` });
  assert.ok((await call('read')).text.includes('Second page'));
  await call('back');
  await call('forward');
  await call('reload');
  await call('back');
  const extras: string[] = [];
  for (let count = 0; count < 3; count++)
    extras.push((await invoke({ action: 'open', url })).pageId);
  await assert.rejects(invoke({ action: 'open', url }), /four owned pages/);
  for (const extra of extras) await invoke({ action: 'close', pageId: extra });
  await assert.rejects(
    invoke({ action: 'read', pageId: extras[0] }),
    /belongs to this session owner/,
  );
  const pending = call('click', { selector: '#disabled' });
  const stop = setTimeout(() => abort.abort(new Error('Stopped native browser')), 100);
  try {
    await assert.rejects(pending, /Stopped|closed|Target/);
  } finally {
    clearTimeout(stop);
  }
  await browser.dispose();
  await assert.rejects(call('read'), /Stopped/);
  console.log(
    JSON.stringify({
      ownedBrowser: true,
      approvals,
      widths: [420, 1100],
      forms: true,
      history: true,
      exactSelectors: true,
      passwordApproved: true,
      actualPNGs: true,
      Stop: true,
      disposed: true,
      inferenceRequests: 0,
    }),
  );
} finally {
  clearTimeout(watchdog);
  await browser.dispose();
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
