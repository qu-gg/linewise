import type { ContentBlock } from '@agentclientprotocol/sdk';
import { decodeImage, type ImagePayload } from './image-policy.js';
import {
  MAX_PROMPT_ENCODED_BYTES,
  MAX_TOTAL_IMAGE_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  encodePromptBytes,
} from './attachment-policy.js';

export async function promptBlocks(
  text: string,
  attached?:
    | { uri: string; text: string; image?: ImagePayload }
    | { uri: string; text: string; image?: ImagePayload }[],
): Promise<ContentBlock[]> {
  const snapshots = attached ? (Array.isArray(attached) ? attached : [attached]) : [];
  let textBytes = Buffer.byteLength(text, 'utf8');
  let imageBytes = 0;
  for (const snapshot of snapshots) {
    textBytes += Buffer.byteLength(snapshot.text, 'utf8');
    if (snapshot.image) imageBytes += decodeImage(snapshot.image).byteLength;
  }
  if (textBytes > MAX_TOTAL_TEXT_BYTES)
    throw new Error('Attachments exceed the 16 MiB text budget.');
  if (imageBytes > MAX_TOTAL_IMAGE_BYTES)
    throw new Error('Attachments exceed the 20 MiB image budget.');
  if (encodePromptBytes(textBytes, imageBytes) > MAX_PROMPT_ENCODED_BYTES)
    throw new Error('Prompt content exceeds the 24 MiB encoded budget.');
  const blocks: ContentBlock[] = [{ type: 'text', text }];
  for (const snapshot of snapshots) {
    if (snapshot.image) {
      blocks.push({ type: 'text', text: snapshot.text }, { type: 'image', ...snapshot.image });
      continue;
    }
    blocks.push({
      type: 'resource',
      resource: { uri: snapshot.uri, mimeType: 'text/plain', text: snapshot.text },
    });
  }
  return blocks;
}
