/** Shared context-payload policy. These are Linewise ingress limits, not model limits. */
export const MAX_ATTACHMENTS = 8;
export const MAX_TEXT_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_TEXT_BYTES = 16 * 1024 * 1024;
export const MAX_BROWSER_TEXT_BYTES = 1 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_PROMPT_ENCODED_BYTES = 24 * 1024 * 1024;

/** Inline values must stay compatible with the persisted state schema. */
export const INLINE_TEXT_BYTES = 128_000;
export const INLINE_IMAGE_BYTES = 512 * 1024;

export function encodedImageBytes(decoded: number): number {
  return 4 * Math.ceil(decoded / 3);
}

export function encodePromptBytes(text: number, images: number): number {
  return text + encodedImageBytes(images);
}
