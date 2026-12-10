import * as vscode from 'vscode';
import type { ContextAttachments } from './context.js';
import type { ImageSnapshots } from './host-image-context.js';
import type { Attachment } from './state.js';

export async function inspectAttachment(
  snapshot: Attachment,
  attachments: ContextAttachments | undefined,
  images: ImageSnapshots,
): Promise<void> {
  if (snapshot.artifact && !attachments) throw new Error('Attachment storage is unavailable.');
  const payload = attachments
    ? await attachments.payload(snapshot)
    : { text: snapshot.text, image: snapshot.image };
  if (payload.image) {
    const uri = images.capture(payload.image);
    await vscode.commands.executeCommand('vscode.open', uri, { preview: true });
    return;
  }
  const document = await vscode.workspace.openTextDocument({
    content: payload.text,
    language: 'plaintext',
  });
  await vscode.commands.executeCommand('vscode.open', document.uri, { preview: true });
}
