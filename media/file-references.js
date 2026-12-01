import { escapeHtml } from './escape-html.js';

const MAX_FILE_REFERENCE_LENGTH = 512;
const FILE_LOCATION = /^(.*?)(?::(\d+)(?::(\d+))?)?$/;
const FILE_SEGMENT = /^[A-Za-z0-9_.@+ -]+$/;
const FILE_EXTENSION = /^[A-Za-z0-9]{1,10}$/;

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
  return `<a class="file-reference" href="#file:${escaped}" title="Open ${escaped}"><span class="codicon codicon-file"></span><code>${escaped}</code></a>`;
}
