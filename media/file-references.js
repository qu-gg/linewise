import { escapeHtml } from './escape-html.js';

const MAX_FILE_REFERENCE_LENGTH = 512;
const FILE_LOCATION = /^(.*?)(?::(\d+)(?::(\d+))?)?$/;
const FILE_SEGMENT = /^[A-Za-z0-9_.@+ -]+$/;
const FILE_EXTENSION = /^[A-Za-z0-9]{1,10}$/;
const SPECIAL_ICONS = {
  md: 'markdown',
  mdx: 'markdown',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  rb: 'ruby',
  pdf: 'file-pdf',
};
const EXTENSION_GROUPS = [
  [
    'file-code',
    new Set(
      'astro bash bat c cc cfg cjs cmd conf cpp cs css fish go h hpp htm html java js jsx kt kts less lua mjs php pl properties ps1 r rb rs scss sh sql svelte swift toml ts tsx vue xml yaml yml zsh'.split(
        ' ',
      ),
    ),
  ],
  [
    'file-media',
    new Set('avif bmp gif ico jpeg jpg mov mp3 mp4 ogg png svg tiff wav webm webp'.split(' ')),
  ],
  ['file-zip', new Set('7z bz2 gz rar tar tgz xz zip'.split(' '))],
  ['file-text', new Set('csv env gitignore ini lock log tsv txt'.split(' '))],
  ['file-binary', new Set('a bin dll dylib exe o so wasm'.split(' '))],
];

function fileIcon(name) {
  const extension = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return (
    SPECIAL_ICONS[extension] ??
    EXTENSION_GROUPS.find(([, extensions]) => extensions.has(extension))?.[0] ??
    'file'
  );
}

function referenceSegments(reference) {
  if (
    /[\\<>"'`|*?]/.test(reference) ||
    reference.includes('://') ||
    reference.startsWith('www.') ||
    reference.startsWith('//')
  )
    return null;
  if (reference.includes('@') && !reference.includes('/')) return null;
  const segments = reference.split('/');
  if (segments[0] === '') segments.shift();
  if (
    !segments.length ||
    segments.some((segment) => !FILE_SEGMENT.test(segment) || segment !== segment.trim())
  )
    return null;
  return segments;
}

function hasFileExtension(name) {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return false;
  const extension = name.slice(dot + 1);
  return FILE_EXTENSION.test(extension) && /[A-Za-z]/.test(extension);
}

export function fileReference(text) {
  if (!text || text.length > MAX_FILE_REFERENCE_LENGTH || text !== text.trim()) return null;
  const reference = FILE_LOCATION.exec(text)?.[1];
  if (!reference || reference.length > MAX_FILE_REFERENCE_LENGTH) return null;
  const segments = referenceSegments(reference);
  if (!segments) return null;
  return hasFileExtension(segments.at(-1)) ? text : null;
}

export function fileReferenceValue(reference) {
  const escaped = escapeHtml(reference);
  const path = FILE_LOCATION.exec(reference)?.[1] ?? reference;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const suffix = reference.slice(path.length);
  return `<a class="file-reference" href="#file:${escaped}" title="${escapeHtml(path)}"><span class="codicon codicon-${fileIcon(name)}"></span><span class="file-reference-label">${escapeHtml(name)}</span>${suffix ? `<span class="file-reference-location">${escapeHtml(suffix)}</span>` : ''}</a>`;
}
