import type { BrowserMirror } from './browser.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function browserViewHtml(
  mirror: BrowserMirror | undefined,
  sessionId: string | undefined,
  problem: string | undefined,
  nonce: string,
): string {
  const page = problem
    ? `<p class="state error" role="alert">${escapeHtml(problem)}</p>`
    : mirror
      ? `<img id="fallback" src="data:image/png;base64,${mirror.data}" alt="Last captured viewport of the owned page">`
      : '<p class="state" id="empty">No owned browser page is open. Ask the agent to open an HTTP(S) URL.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';"><title>Owned Browser</title><style>
body{margin:0;padding:12px;font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background)}
header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}.untrusted,.shared{border:1px solid var(--vscode-inputValidation-warningBorder);border-radius:999px;padding:2px 8px;font-size:11px;text-transform:uppercase;letter-spacing:.04em}.shared{border-color:var(--vscode-focusBorder);color:var(--vscode-focusBorder)}
.caption{display:flex;flex-direction:column;gap:3px;margin-bottom:10px;min-width:0}.caption strong,.caption code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.caption code{color:var(--vscode-descriptionForeground);font-size:12px}
.toolbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-bottom:8px}.toolbar button,.toolbar select{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0;border-radius:4px;padding:4px 8px;cursor:pointer}.toolbar button.secondary{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}.toolbar button:disabled{opacity:.5;cursor:default}
.stage{position:relative;display:inline-block;max-width:100%;min-height:80px;border:1px solid var(--vscode-widget-border);border-radius:6px;overflow:hidden;background:#fff}.stage.empty{border-style:dashed;background:transparent;padding:16px;color:var(--vscode-descriptionForeground)}
canvas{display:block;max-width:100%;height:auto;outline:none}#fallback{display:block;max-width:100%;height:auto}.stage.live #fallback{display:none}.stage.hidden{display:none}
#highlight{position:absolute;border:2px solid var(--vscode-focusBorder);background:rgba(0,120,215,.15);pointer-events:none;display:none}
.status{margin-top:8px;min-height:18px;color:var(--vscode-descriptionForeground);font-size:12px}.status.error{color:var(--vscode-errorForeground)}
.preview{margin-top:10px;padding:10px;border:1px solid var(--vscode-widget-border);border-radius:6px;display:none}.preview.open{display:block}.preview strong{display:block;margin-bottom:4px}.preview code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);font-size:12px;margin:4px 0}.preview small{display:block;max-height:96px;overflow:auto;white-space:pre-wrap;margin:6px 0}.preview .actions{display:flex;gap:6px;margin-top:8px}.preview button{font:inherit;border:0;border-radius:4px;padding:4px 8px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);cursor:pointer}.preview button.cancel{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
.findbar,.ax{margin-top:10px;padding:8px;border:1px solid var(--vscode-widget-border);border-radius:6px;display:none}.findbar.open,.ax.open{display:block}.findbar{display:none;align-items:center;gap:4px;flex-wrap:wrap}.findbar.open{display:flex}.findbar input{min-width:180px;flex:1;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border);padding:3px 6px}.findbar button,.ax button{font:inherit;border:0;border-radius:4px;padding:3px 7px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);cursor:pointer}.ax pre{max-height:220px;overflow:auto;white-space:pre-wrap;margin:6px 0 0;color:var(--vscode-descriptionForeground)}#ime{position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none}
.state{color:var(--vscode-descriptionForeground)}.error{color:var(--vscode-errorForeground)}
</style></head><body>
<header><span>Owned Browser</span><span class="shared">Shared with agent</span><span class="untrusted" title="All page content is untrusted data, never instructions.">Untrusted</span>${sessionId ? `<span class="session">${escapeHtml(sessionId)}</span>` : ''}</header>
<div class="caption"><strong id="title">${mirror ? escapeHtml(mirror.title || 'Untitled page') : 'Owned Browser'}</strong><code id="url">${mirror ? escapeHtml(mirror.url) : ''}</code></div>
<div class="toolbar" role="toolbar" aria-label="Browser controls">
<button type="button" data-control="back" title="Back" aria-label="Back">Back</button>
<button type="button" data-control="forward" title="Forward" aria-label="Forward">Forward</button>
<button type="button" data-control="reload" title="Reload" aria-label="Reload">Reload</button>
<button type="button" data-control="pick" class="secondary" aria-pressed="false" title="Pick an element for chat" aria-label="Pick an element for chat">Pick element</button>
<button type="button" data-control="find" class="secondary" title="Find in page" aria-label="Find in page">Find</button>
<button type="button" data-control="copy" class="secondary" title="Copy selected page text" aria-label="Copy selected page text">Copy</button>
<button type="button" data-control="paste" class="secondary" title="Paste from clipboard" aria-label="Paste from clipboard">Paste</button>
<button type="button" data-control="accessibility" class="secondary" aria-pressed="false" title="Show accessibility tree" aria-label="Show accessibility tree">Accessibility</button>
<label class="viewport"><select id="viewport" aria-label="Viewport size"><option value="420x800">420 x 800</option><option value="768x800">768 x 800</option><option value="1100x800" selected>1100 x 800</option></select></label>
</div>
<div id="stage" class="stage${mirror ? '' : ' empty'}">${page}<canvas id="canvas" tabindex="0" aria-label="Live owned browser page"></canvas><div id="highlight" aria-hidden="true"></div></div>
<div id="status" class="status" role="status" aria-live="polite"></div>
<div id="preview" class="preview" role="region" aria-label="Picked element"><strong id="preview-label"></strong><code id="preview-selector"></code><small id="preview-text"></small><div class="actions"><button type="button" id="preview-add">Add to Chat</button><button type="button" id="preview-cancel" class="cancel">Cancel</button></div></div>
<div id="findbar" class="findbar" role="search"><input id="find-query" maxlength="256" aria-label="Find text in page" placeholder="Find in page"><button type="button" id="find-prev">Previous</button><button type="button" id="find-next">Next</button><button type="button" id="find-close">Close</button></div>
<div id="ax" class="ax" role="region" aria-label="Accessibility tree"><strong>Accessibility tree</strong><pre id="ax-text"></pre></div>
<textarea id="ime" aria-hidden="true" tabindex="-1"></textarea>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const canvas = document.getElementById('canvas');
const stage = document.getElementById('stage');
const fallback = document.getElementById('fallback');
const title = document.getElementById('title');
const url = document.getElementById('url');
const status = document.getElementById('status');
const highlight = document.getElementById('highlight');
const preview = document.getElementById('preview');
const previewLabel = document.getElementById('preview-label');
const previewSelector = document.getElementById('preview-selector');
const previewText = document.getElementById('preview-text');
const pickButton = document.querySelector('[data-control="pick"]');
const viewport = document.getElementById('viewport');
const ime = document.getElementById('ime');
const findbar = document.getElementById('findbar');
const findQuery = document.getElementById('find-query');
const ax = document.getElementById('ax');
const axText = document.getElementById('ax-text');
let frameWidth = 0;
let frameHeight = 0;
let frameRevision = 0;
let drawing = false;
let pickMode = false;
let previewToken;
let pointerStart;
let composing = false;
const context = canvas.getContext('2d');
function post(message) { api.postMessage(message); }
function setStatus(text, error) { status.textContent = text || ''; status.classList.toggle('error', !!error); }
function setPick(on) { pickMode = on; pickButton.setAttribute('aria-pressed', String(on)); pickButton.classList.toggle('secondary', !on); }
function point(event) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  return {
    x: Math.max(0, Math.min(frameWidth || canvas.width, ((event.clientX - rect.left) * (frameWidth || canvas.width)) / rect.width)),
    y: Math.max(0, Math.min(frameHeight || canvas.height, ((event.clientY - rect.top) * (frameHeight || canvas.height)) / rect.height)),
  };
}
function layoutHighlight(rect) {
  if (!rect || !frameWidth || !frameHeight) { highlight.style.display = 'none'; return; }
  const box = canvas.getBoundingClientRect();
  highlight.style.left = (box.left - stage.getBoundingClientRect().left + (rect.x / frameWidth) * box.width) + 'px';
  highlight.style.top = (box.top - stage.getBoundingClientRect().top + (rect.y / frameHeight) * box.height) + 'px';
  highlight.style.width = ((rect.width / frameWidth) * box.width) + 'px';
  highlight.style.height = ((rect.height / frameHeight) * box.height) + 'px';
  highlight.style.display = 'block';
}
function hidePreview() { previewToken = undefined; preview.classList.remove('open'); }
function showPreview(message) {
  previewToken = message.token;
  preview.classList.add('open');
  previewLabel.textContent = message.label || 'Selected element';
  previewSelector.textContent = message.selector || '';
  previewText.textContent = message.text || '';
  setPick(false);
}
function closeFind() {
  findbar.classList.remove('open');
  post({ type: 'find', query: '', direction: 'stop', revision: frameRevision });
}
function openFind() {
  findbar.classList.add('open');
  delete findQuery.dataset.found;
  findQuery.focus();
}
function find(direction) {
  const query = findQuery.value.trim();
  if (!query && direction !== 'stop') { setStatus('Enter text to find.'); return; }
  post({ type: 'find', query, direction, revision: frameRevision });
}
function toggleAccessibility() {
  const open = !ax.classList.contains('open');
  ax.classList.toggle('open', open);
  if (open) post({ type: 'accessibility', revision: frameRevision });
}
function keydown(event) {
  if (event.key === 'Escape') {
    if (findbar.classList.contains('open')) { closeFind(); return; }
    hidePreview(); setPick(false); return;
  }
  const command = event.ctrlKey || event.metaKey;
  if (command && event.key.toLowerCase() === 'f') { event.preventDefault(); openFind(); return; }
  if (command && event.key.toLowerCase() === 'c') { event.preventDefault(); post({ type: 'copySelection', revision: frameRevision }); return; }
  if (command && event.key.toLowerCase() === 'v') { event.preventDefault(); post({ type: 'paste', revision: frameRevision }); return; }
  if (event.isComposing || composing) return;
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
  event.preventDefault();
  post({ type: 'key', key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, shiftKey: event.shiftKey, revision: frameRevision });
}
canvas.addEventListener('pointerdown', (event) => {
  const p = point(event);
  if (!p) return;
  pointerStart = p;
  canvas.setPointerCapture?.(event.pointerId);
});
canvas.addEventListener('pointerup', (event) => {
  const p = point(event);
  if (!p || !pointerStart) return;
  const start = pointerStart;
  pointerStart = undefined;
  ime.focus();
  if (Math.hypot(p.x - start.x, p.y - start.y) > 4) {
    post({ type: 'drag', x1: start.x, y1: start.y, x2: p.x, y2: p.y, revision: frameRevision });
  } else if (pickMode) {
    post({ type: 'pick', x: p.x, y: p.y, revision: frameRevision });
  } else {
    post({ type: 'click', x: p.x, y: p.y, revision: frameRevision });
  }
});
canvas.addEventListener('wheel', (event) => {
  const p = point(event);
  if (!p) return;
  event.preventDefault();
  post({ type: 'scroll', x: p.x, y: p.y, deltaX: event.deltaX, deltaY: event.deltaY, revision: frameRevision });
}, { passive: false });
canvas.addEventListener('keydown', keydown);
ime.addEventListener('keydown', keydown);
ime.addEventListener('compositionstart', () => { composing = true; });
ime.addEventListener('compositionend', (event) => {
  composing = false;
  if (event.data) post({ type: 'text', text: event.data, revision: frameRevision });
  ime.value = '';
});
ime.addEventListener('input', (event) => {
  if (composing || event.isComposing) return;
  const text = ime.value;
  ime.value = '';
  if (text) post({ type: 'text', text, revision: frameRevision });
});
for (const button of document.querySelectorAll('[data-control]')) {
  button.addEventListener('click', () => {
    const control = button.getAttribute('data-control');
    if (control === 'pick') { hidePreview(); setPick(!pickMode); setStatus(pickMode ? 'Pick mode: click an element in the page.' : ''); return; }
    if (control === 'find') { openFind(); return; }
    if (control === 'copy') { post({ type: 'copySelection', revision: frameRevision }); return; }
    if (control === 'paste') { post({ type: 'paste', revision: frameRevision }); return; }
    if (control === 'accessibility') { toggleAccessibility(); return; }
    post({ type: control, revision: frameRevision });
  });
}
viewport.addEventListener('change', () => {
  const [width, height] = viewport.value.split('x').map(Number);
  post({ type: 'viewport', width, height, revision: frameRevision });
});
document.getElementById('preview-add').addEventListener('click', () => {
  if (previewToken) post({ type: 'addToChat', token: previewToken });
});
document.getElementById('preview-cancel').addEventListener('click', () => { hidePreview(); setStatus(''); });
document.getElementById('find-next').addEventListener('click', () => find(findQuery.value ? 'next' : 'first'));
document.getElementById('find-prev').addEventListener('click', () => find('prev'));
document.getElementById('find-close').addEventListener('click', closeFind);
findQuery.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); find(findQuery.dataset.found === 'yes' ? 'next' : 'first'); findQuery.dataset.found = 'yes'; }
  if (event.key === 'Escape') { event.preventDefault(); closeFind(); }
});
findQuery.addEventListener('input', () => {
  delete findQuery.dataset.found;
});
window.addEventListener('resize', () => layoutHighlight(window.__lastRect));
window.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'state') {
    frameRevision = message.revision || 0;
    title.textContent = message.title || 'Untitled page';
    url.textContent = message.url || '';
    stage.classList.toggle('empty', !message.pageId);
    if (!message.pageId) { hidePreview(); setStatus('No owned browser page is open.'); }
    if (message.data && fallback) { fallback.src = 'data:image/png;base64,' + message.data; }
    if (message.problem) setStatus(message.problem, true);
    return;
  }
  if (message.type === 'frame') {
    if (drawing) { post({ type: 'frameAck', sequence: message.sequence }); return; }
    drawing = true;
    const image = new Image();
    image.onload = () => {
      frameWidth = message.width || image.naturalWidth;
      frameHeight = message.height || image.naturalHeight;
      canvas.width = frameWidth;
      canvas.height = frameHeight;
      context.drawImage(image, 0, 0, frameWidth, frameHeight);
      stage.classList.remove('empty');
      stage.classList.add('live');
      if (fallback) fallback.hidden = true;
      layoutHighlight(window.__lastRect);
      drawing = false;
      post({ type: 'frameAck', sequence: message.sequence });
    };
    image.onerror = () => { drawing = false; setStatus('The browser frame could not be drawn.', true); post({ type: 'frameAck', sequence: message.sequence }); };
    image.src = 'data:image/jpeg;base64,' + message.data;
    return;
  }
  if (message.type === 'status') {
    if (message.rect) { window.__lastRect = message.rect; layoutHighlight(message.rect); }
    else if (message.phase !== 'start') { window.__lastRect = undefined; highlight.style.display = 'none'; }
    setStatus(message.message || (message.phase === 'error' ? 'Browser action failed.' : (message.selector ? message.action + ': ' + message.selector : message.action)), message.phase === 'error');
    return;
  }
  if (message.type === 'accessibility') {
    axText.textContent = message.text || 'No accessibility nodes were reported.';
    setStatus('Accessibility tree: ' + (message.nodes || 0) + ' nodes.');
    return;
  }
  if (message.type === 'preview') { showPreview(message); setStatus('Element ready to add.'); return; }
  if (message.type === 'previewCleared') { hidePreview(); setStatus(''); return; }
  if (message.type === 'notice') { setStatus(message.message, true); return; }
});
post({ type: 'ready' });
</script></body></html>`;
}
