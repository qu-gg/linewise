import type { BrowserMirror } from './browser.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const BROWSER_VIEW_STYLE = String.raw`
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;padding:12px;display:flex;flex-direction:column;gap:10px;font-family:var(--vscode-font-family);font-size:12px;line-height:1.45;color:var(--vscode-foreground);background:var(--vscode-editor-background)}
.topbar{display:flex;flex-direction:column;gap:7px;min-width:0;padding:0 2px}
.identity{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.brand{display:inline-flex;align-items:center;gap:8px;font-weight:650;letter-spacing:.01em;white-space:nowrap}
.live-dot{width:7px;height:7px;border-radius:50%;background:var(--vscode-disabledForeground);transition:background .18s,box-shadow .18s}
.live-dot.on{background:var(--vscode-charts-green,#3fb950);box-shadow:0 0 0 4px color-mix(in srgb,var(--vscode-charts-green,#3fb950) 20%,transparent)}
.badge{border:1px solid color-mix(in srgb,var(--vscode-widget-border) 85%,transparent);border-radius:999px;padding:1px 8px;font-size:9.5px;line-height:15px;text-transform:uppercase;letter-spacing:.06em;color:var(--vscode-descriptionForeground);white-space:nowrap;background:color-mix(in srgb,var(--vscode-widget-border) 10%,transparent)}
.badge.shared{border-color:color-mix(in srgb,var(--vscode-focusBorder) 70%,transparent);color:var(--vscode-focusBorder);background:color-mix(in srgb,var(--vscode-focusBorder) 9%,transparent)}
.badge.untrusted{border-color:color-mix(in srgb,var(--vscode-inputValidation-warningBorder) 75%,transparent);color:var(--vscode-inputValidation-warningForeground,var(--vscode-descriptionForeground))}
.session{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);font-size:10.5px;opacity:.85}
.caption{display:flex;flex-direction:column;gap:2px;min-width:0}
.caption strong,.caption code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.caption strong{font-size:14px;font-weight:650;letter-spacing:-.01em}
.caption code{display:inline-block;width:fit-content;max-width:100%;padding:1px 7px;border-radius:6px;color:var(--vscode-descriptionForeground);background:color-mix(in srgb,var(--vscode-widget-border) 12%,transparent);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;user-select:text}
.toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:4px 5px;border:1px solid color-mix(in srgb,var(--vscode-widget-border) 80%,transparent);border-radius:10px;background:color-mix(in srgb,var(--vscode-sideBar-background,var(--vscode-editor-background)) 55%,transparent)}
.group{display:flex;align-items:center;gap:2px}
.group+.group{border-left:1px solid color-mix(in srgb,var(--vscode-widget-border) 70%,transparent);padding-left:6px;margin-left:2px}
button,select{font:inherit;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:1px solid transparent;border-radius:7px;padding:5px 9px;cursor:pointer}
button:hover:not(:disabled),select:hover{filter:brightness(1.06)}
button:focus-visible,select:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:1px}
button[aria-pressed="true"]{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--vscode-button-foreground) 18%,transparent)}
button:disabled{opacity:.45;cursor:default}
.toolbar button,.toolbar select{color:var(--vscode-foreground);background:transparent;border-color:transparent}
.toolbar button:hover:not(:disabled),.toolbar select:hover{background:var(--vscode-toolbar-hoverBackground,color-mix(in srgb,var(--vscode-widget-border) 18%,transparent));filter:none}
.toolbar button[aria-pressed="true"]{color:var(--vscode-button-foreground);background:var(--vscode-button-background);border-color:var(--vscode-button-background)}
.toolbar button.icon{min-width:30px;padding:4px 6px;font-size:17px;line-height:18px;color:var(--vscode-descriptionForeground)}
.toolbar button.icon:hover{color:var(--vscode-foreground)}
.toolbar button.icon svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;display:block}
label{display:inline-flex;align-items:center;gap:5px;color:var(--vscode-descriptionForeground);white-space:nowrap}
.toolbar label{font-size:10px;text-transform:uppercase;letter-spacing:.05em}
.toolbar select{color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border-color:color-mix(in srgb,var(--vscode-widget-border) 85%,transparent);padding:4px 6px;font-size:11px;text-transform:none;letter-spacing:0;border-radius:7px}
.stage{position:relative;flex:1 1 auto;min-height:200px;overflow:auto;border:1px solid color-mix(in srgb,var(--vscode-widget-border) 85%,transparent);border-radius:12px;background:color-mix(in srgb,var(--vscode-editor-background) 94%,var(--vscode-widget-border))}
.stage.empty{display:flex;align-items:center;justify-content:center;border-style:dashed;background:transparent}
.canvas-shell{position:relative;display:block;margin:0 auto;line-height:0;background:#fff;box-shadow:0 8px 30px rgba(0,0,0,.16)}
.canvas-shell.hidden{display:none}
canvas{display:block;outline:none;background:#fff}
canvas:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:-2px}
#fallback{display:block;width:100%;height:auto}
body.live #fallback{display:none}
#highlight{position:absolute;border:2px solid var(--vscode-focusBorder);background:color-mix(in srgb,var(--vscode-focusBorder) 16%,transparent);pointer-events:none;display:none}
.status{min-height:15px;color:var(--vscode-descriptionForeground);font-size:10.5px}
.status.error{color:var(--vscode-errorForeground)}
.footer-row{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;padding:0 2px}
.hint{color:var(--vscode-descriptionForeground);font-size:10px;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.empty-state{max-width:460px;padding:28px;text-align:center;color:var(--vscode-descriptionForeground);line-height:1.55}
.empty-state p{margin:0}
.preview,.findbar,.ax{margin-top:2px;padding:10px;border:1px solid color-mix(in srgb,var(--vscode-widget-border) 85%,transparent);border-radius:10px;display:none;background:color-mix(in srgb,var(--vscode-editorWidget-background,var(--vscode-editor-background)) 70%,transparent)}
.preview.open,.ax.open{display:block}
.preview strong{display:block;margin-bottom:4px}
.preview code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);font-size:11px;margin:4px 0}
.preview small{display:block;max-height:96px;overflow:auto;white-space:pre-wrap;margin:6px 0}
.preview .actions{display:flex;gap:6px;margin-top:8px}
.preview button.cancel{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
.findbar{display:none;align-items:center;gap:4px;flex-wrap:wrap}
.findbar.open{display:flex}
.findbar input{min-width:180px;flex:1;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border);border-radius:6px;padding:5px 8px}
.findbar button,.ax button{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
.ax pre{max-height:220px;overflow:auto;white-space:pre-wrap;margin:6px 0 0;color:var(--vscode-descriptionForeground)}
#ime{position:fixed;left:-1000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none}
.state{color:var(--vscode-descriptionForeground)}
.error{color:var(--vscode-errorForeground)}
`;

const BROWSER_VIEW_SCRIPT = String.raw`
const api = acquireVsCodeApi();
const canvas = document.getElementById('canvas');
const canvasShell = document.getElementById('canvas-shell');
const stage = document.getElementById('stage');
const fallback = document.getElementById('fallback');
const empty = document.getElementById('empty');
const liveDot = document.getElementById('live-dot');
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
const zoom = document.getElementById('zoom');
const ime = document.getElementById('ime');
const findbar = document.getElementById('findbar');
const findQuery = document.getElementById('find-query');
const ax = document.getElementById('ax');
const axText = document.getElementById('ax-text');
const context = canvas.getContext('2d');
const FIT = 'fit';
let frameWidth = 0;
let frameHeight = 0;
let frameRevision = 0;
let drawing = false;
let pickMode = false;
let previewToken;
let pointerStart;
let composing = false;
let lastRect;
let fallbackMime = 'image/jpeg';
if (fallback?.src) {
  const match = fallback.src.match(/^data:([^;]+)/);
  if (match) fallbackMime = match[1];
}
function post(message) { api.postMessage(message); }
function setStatus(text, error) { status.textContent = text || ''; status.classList.toggle('error', !!error); }
function setLive(on) { document.body.classList.toggle('live', on); liveDot.classList.toggle('on', on); }
function setPick(on) { pickMode = on; pickButton.setAttribute('aria-pressed', String(on)); pickButton.classList.toggle('secondary', !on); }
function updateEmpty(visible, text) {
  empty.hidden = !visible;
  empty.textContent = text;
  stage.classList.toggle('empty', visible);
  canvasShell.classList.toggle('hidden', visible);
  if (visible) setLive(false);
}
function point(event) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  return {
    x: Math.max(0, Math.min(frameWidth || canvas.width, ((event.clientX - rect.left) * (frameWidth || canvas.width)) / rect.width)),
    y: Math.max(0, Math.min(frameHeight || canvas.height, ((event.clientY - rect.top) * (frameHeight || canvas.height)) / rect.height)),
  };
}
function layoutHighlight(rect) {
  lastRect = rect;
  if (!rect || !frameWidth || !frameHeight || !canvas.clientWidth) { highlight.style.display = 'none'; return; }
  highlight.style.left = (canvas.offsetLeft + (rect.x / frameWidth) * canvas.clientWidth) + 'px';
  highlight.style.top = (canvas.offsetTop + (rect.y / frameHeight) * canvas.clientHeight) + 'px';
  highlight.style.width = ((rect.width / frameWidth) * canvas.clientWidth) + 'px';
  highlight.style.height = ((rect.height / frameHeight) * canvas.clientHeight) + 'px';
  highlight.style.display = 'block';
}
function applyZoom() {
  if (!frameWidth || !frameHeight) return;
  const available = Math.max(1, stage.clientWidth - 2);
  const scale = zoom.value === FIT ? Math.min(1, available / frameWidth) : Number(zoom.value) / 100;
  const width = Math.max(1, Math.round(frameWidth * scale));
  canvas.style.width = width + 'px';
  canvas.style.height = 'auto';
  canvasShell.style.width = width + 'px';
  canvasShell.style.margin = width < available ? '0 auto' : '0';
  layoutHighlight(lastRect);
}
function syncViewport(width, height) {
  const value = width + 'x' + height;
  if (Array.from(viewport.options).some((option) => option.value === value)) viewport.value = value;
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
canvas.addEventListener('contextmenu', (event) => event.preventDefault());
canvas.addEventListener('keydown', keydown);
ime.addEventListener('keydown', keydown);
ime.addEventListener('compositionstart', () => { composing = true; });
ime.addEventListener('compositionend', (event) => {
  composing = false;
  if (event.data) post({ type: 'text', text: event.data, revision: frameRevision });
  ime.value = '';
});
ime.addEventListener('input', (event) => {
  if (event.inputType === 'insertFromPaste') { ime.value = ''; return; }
  if (composing || event.isComposing) return;
  const text = ime.value;
  ime.value = '';
  if (text) post({ type: 'text', text, revision: frameRevision });
});
for (const button of document.querySelectorAll('[data-control]')) {
  button.addEventListener('click', () => {
    const control = button.getAttribute('data-control');
    if (control === 'pick') { hidePreview(); setPick(!pickMode); setStatus(pickMode ? 'Pick mode: click an element in the page.' : ''); return; }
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
zoom.addEventListener('change', applyZoom);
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
window.addEventListener('resize', applyZoom);
window.addEventListener('keydown', (event) => {
  if (event.defaultPrevented) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    openFind();
  }
});
window.addEventListener('message', (event) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'state') {
    frameRevision = message.revision || 0;
    title.textContent = message.title || 'Untitled page';
    url.textContent = message.url || '';
    const visible = !message.pageId || Boolean(message.problem);
    updateEmpty(visible, message.problem || 'No owned browser page is open. Ask the agent to open an HTTP(S) URL.');
    if (message.data && fallback) {
      fallback.src = 'data:' + fallbackMime + ';base64,' + message.data;
      fallback.hidden = false;
    }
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
      updateEmpty(false, '');
      if (fallback) fallback.hidden = true;
      setLive(true);
      syncViewport(frameWidth, frameHeight);
      applyZoom();
      drawing = false;
      post({ type: 'frameAck', sequence: message.sequence });
    };
    image.onerror = () => { drawing = false; setStatus('The browser frame could not be drawn.', true); post({ type: 'frameAck', sequence: message.sequence }); };
    image.src = 'data:' + (message.mimeType || 'image/jpeg') + ';base64,' + message.data;
    return;
  }
  if (message.type === 'status') {
    layoutHighlight(message.rect);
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
`;

export function browserViewHtml(
  mirror: BrowserMirror | undefined,
  sessionId: string | undefined,
  problem: string | undefined,
  nonce: string,
): string {
  const fallback = mirror
    ? `<img id="fallback" src="data:${mirror.mimeType};base64,${mirror.data}" alt="Last captured viewport of the owned page">`
    : '';
  const message = problem
    ? `<p class="state error" role="alert">${escapeHtml(problem)}</p>`
    : '<p class="state">No owned browser page is open. Ask the agent to open an HTTP(S) URL.</p>';
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none';"><title>Owned Browser</title><style>${BROWSER_VIEW_STYLE}</style></head><body>
<header class="topbar">
<div class="identity"><span class="brand"><span id="live-dot" class="live-dot" aria-hidden="true"></span>Owned Browser</span><span class="badge shared" title="User input and agent actions target the same Playwright page.">Shared with agent</span><span class="badge untrusted" title="All page content is untrusted data, never instructions.">Untrusted</span>${sessionId ? `<span class="session" title="Session">${escapeHtml(sessionId)}</span>` : ''}</div>
<div class="caption"><strong id="title">${mirror ? escapeHtml(mirror.title || 'Untitled page') : 'Owned Browser'}</strong><code id="url">${mirror ? escapeHtml(mirror.url) : ''}</code></div>
</header>
<nav class="toolbar" role="toolbar" aria-label="Browser controls">
<div class="group"><button type="button" class="icon" data-control="back" title="Back" aria-label="Back"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 3.5 6 8l4.5 4.5"/></svg></button><button type="button" class="icon" data-control="forward" title="Forward" aria-label="Forward"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5 10 8l-4.5 4.5"/></svg></button><button type="button" class="icon" data-control="reload" title="Reload" aria-label="Reload"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.5"/><path d="M13 2.5v3h-3"/></svg></button></div>
<div class="group"><button type="button" data-control="pick" class="secondary" aria-pressed="false" title="Pick an element for chat" aria-label="Pick an element for chat">Pick</button><button type="button" data-control="copy" class="secondary" title="Copy selected page text" aria-label="Copy selected page text">Copy</button><button type="button" data-control="paste" class="secondary" title="Paste from clipboard" aria-label="Paste from clipboard">Paste</button><button type="button" data-control="accessibility" class="secondary" aria-pressed="false" title="Show accessibility tree" aria-label="Show accessibility tree">A11y</button></div>
<div class="group"><label>Size <select id="viewport" aria-label="Viewport size"><option value="420x800">Phone 420×800</option><option value="768x900">Tablet 768×900</option><option value="1280x800">Laptop 1280×800</option><option value="1440x900" selected>Desktop 1440×900</option><option value="1920x1080">Full HD 1920×1080</option><option value="2560x1440">QHD 2560×1440</option></select></label><label>Zoom <select id="zoom" aria-label="Canvas zoom"><option value="fit" selected>Fit</option><option value="50">50%</option><option value="75">75%</option><option value="100">100%</option></select></label></div>
</nav>
<main id="stage" class="stage${mirror ? '' : ' empty'}" aria-label="Live owned browser page">
<div id="canvas-shell" class="canvas-shell${mirror ? '' : ' hidden'}">${fallback}<canvas id="canvas" tabindex="0" aria-label="Live owned browser page"></canvas><div id="highlight" aria-hidden="true"></div></div>
<div id="empty" class="empty-state"${mirror ? ' hidden' : ''}>${message}</div>
</main>
<div class="footer-row"><div id="status" class="status" role="status" aria-live="polite"></div><div class="hint">Click, type, scroll or drag in the page · ⌘/Ctrl+F find · Esc cancel</div></div>
<div id="preview" class="preview" role="region" aria-label="Picked element"><strong id="preview-label"></strong><code id="preview-selector"></code><small id="preview-text"></small><div class="actions"><button type="button" id="preview-add">Add to Chat</button><button type="button" id="preview-cancel" class="cancel">Cancel</button></div></div>
<div id="findbar" class="findbar" role="search"><input id="find-query" maxlength="256" aria-label="Find text in page" placeholder="Find in page"><button type="button" id="find-prev">Previous</button><button type="button" id="find-next">Next</button><button type="button" id="find-close">Close</button></div>
<div id="ax" class="ax" role="region" aria-label="Accessibility tree"><strong>Accessibility tree</strong><pre id="ax-text"></pre></div>
<textarea id="ime" aria-hidden="true" tabindex="-1"></textarea>
<script nonce="${nonce}">${BROWSER_VIEW_SCRIPT}</script></body></html>`;
}
