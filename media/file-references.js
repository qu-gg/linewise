import { escapeHtml } from './escape-html.js';
import { SETI_FILE_EXTENSIONS, SETI_FILE_NAMES } from './seti-icons.js';
import { SETI_ICONS } from './seti-icon-visuals.js';

const MAX_FILE_REFERENCE_LENGTH = 512;
const FILE_LOCATION = /^(.*?)(?::(\d+)(?::(\d+))?)?$/;
const FILE_SEGMENT = /^[A-Za-z0-9_.@+ -]+$/;
const FILE_EXTENSION = /^[A-Za-z0-9]{1,10}$/;

function setiClass(icon) {
  return `seti-${icon.replace(/^_/, '')}`;
}

function fileIcon(name) {
  const lookup = name.toLowerCase();
  if (Object.hasOwn(SETI_FILE_NAMES, lookup)) return SETI_FILE_NAMES[lookup];
  for (let dot = lookup.indexOf('.'); dot >= 0; dot = lookup.indexOf('.', dot + 1)) {
    const extension = lookup.slice(dot + 1);
    if (Object.hasOwn(SETI_FILE_EXTENSIONS, extension)) return SETI_FILE_EXTENSIONS[extension];
  }
  return '_default';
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
  const icon = fileIcon(name);
  const [character, color] = SETI_ICONS[icon];
  const colorClass = color ? ` seti-color-${color.slice(1)}` : '';
  return `<a class="file-reference" href="#file:${escaped}" title="${escapeHtml(path)}"><span class="seti-icon ${setiClass(icon)}${colorClass}" data-icon="${character}" aria-hidden="true"></span><span class="file-reference-label">${escapeHtml(name)}</span>${suffix ? `<span class="file-reference-location">${escapeHtml(suffix)}</span>` : ''}</a>`;
}
