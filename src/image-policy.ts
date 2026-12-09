import { z } from 'zod';
import { INLINE_IMAGE_BYTES, MAX_IMAGE_BYTES, encodedImageBytes } from './attachment-policy.js';

const mime = z.enum(['image/png', 'image/jpeg', 'image/webp']);
export type ImagePayload = { mimeType: z.infer<typeof mime>; data: string };

function imagePayloadWithin(mimeType: string, value: Uint8Array, maxBytes: number): ImagePayload {
  const type = mime.parse(mimeType);
  if (!value.byteLength || value.byteLength > maxBytes)
    throw new Error(`Image snapshot must contain at most ${Math.round(maxBytes / 1024)} KiB.`);
  const bytes = Buffer.from(value);
  const signatures = {
    'image/png': bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'image/jpeg': bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    'image/webp':
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP',
  };
  if (!signatures[type]) throw new Error('Image snapshot signature does not match its MIME.');
  return { mimeType: type, data: bytes.toString('base64') };
}

export function imagePayload(mimeType: string, value: Uint8Array): ImagePayload {
  return imagePayloadWithin(mimeType, value, MAX_IMAGE_BYTES);
}

function decodeWithin(payload: ImagePayload, maxBytes: number): Buffer {
  const encodedLimit = encodedImageBytes(maxBytes);
  if (typeof payload.data !== 'string' || payload.data.length > encodedLimit)
    throw new Error('Image snapshot exceeds its encoded limit.');
  const bytes = Buffer.from(payload.data, 'base64');
  if (bytes.toString('base64') !== payload.data)
    throw new Error('Image snapshot requires canonical base64.');
  imagePayloadWithin(payload.mimeType, bytes, maxBytes);
  return bytes;
}

export function decodeImage(payload: ImagePayload): Buffer {
  return decodeWithin(payload, MAX_IMAGE_BYTES);
}

/** Persisted/agent images stay bounded; larger inputs are stored as artifacts. */
export const imageSchema = z
  .object({ mimeType: mime, data: z.string().max(encodedImageBytes(INLINE_IMAGE_BYTES)) })
  .strict()
  .refine((value) => {
    try {
      decodeWithin(value, INLINE_IMAGE_BYTES);
      return true;
    } catch {
      return false;
    }
  }, 'Invalid bounded image snapshot.');

/** Attachments may enter at the OMP input ceiling before artifact conversion. */
export const imageInputSchema = z
  .object({ mimeType: mime, data: z.string().max(encodedImageBytes(MAX_IMAGE_BYTES)) })
  .strict()
  .refine((value) => {
    try {
      decodeWithin(value, MAX_IMAGE_BYTES);
      return true;
    } catch {
      return false;
    }
  }, 'Invalid image input snapshot.');
