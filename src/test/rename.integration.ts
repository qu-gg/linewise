import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import path from 'node:path';
import { renameWorkspace } from '../host-rename.js';
import { renameRequest } from '../rename-policy.js';
import { ReviewJournal, PathGuard } from '../review.js';
import { WorkspaceFiles } from '../workspace.js';

async function settledText(uri: vscode.Uri, text: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri);
  const deadline = Date.now() + 5_000;
  let stable = 0;
  while (Date.now() < deadline) {
    const disk = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    stable = !document.isDirty && document.getText() === text && disk === text ? stable + 1 : 0;
    if (stable >= 3) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Workspace file did not settle: ${uri.fsPath}`);
}
async function renameWithFreshRetry(
  apply: () => Promise<string>,
  source: vscode.Uri,
  usage: vscode.Uri,
  before: string[],
): Promise<{ completed: number }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse(await apply());
    } catch (error) {
      if (attempt === 3 || !/Rename preimage is stale/.test(String(error))) throw error;
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await new Promise((resolve) => setTimeout(resolve, 250));
      await vscode.workspace.fs.writeFile(source, Buffer.from(before[0]!));
      await vscode.workspace.fs.writeFile(usage, Buffer.from(before[1]!));
      await settledText(source, before[0]!);
      await settledText(usage, before[1]!);
      await vscode.window.showTextDocument(source);
      await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', source);
    }
  }
}

export async function nativeReviewedRename(root: vscode.Uri): Promise<void> {
  const source = vscode.Uri.joinPath(root, 'rename-source.ts');
  const usage = vscode.Uri.joinPath(root, 'rename-usage.ts');
  const before = [
    'export const rate = 7;\n',
    'import {rate} from "./rename-source";\nexport const quote = rate * 3;\n',
  ];
  const provider = vscode.extensions.getExtension('vscode.typescript-language-features');
  assert.ok(provider);
  await provider.activate();
  const files = new WorkspaceFiles(root);
  let persisted = '[]';
  const journal = new ReviewJournal(
    files,
    new PathGuard([root.fsPath]),
    async () => false,
    async (changes) => {
      persisted = JSON.stringify(changes);
    },
  );
  try {
    await vscode.workspace.fs.writeFile(source, Buffer.from(before[0]!));
    await vscode.workspace.fs.writeFile(usage, Buffer.from(before[1]!));
    await settledText(source, before[0]!);
    await settledText(usage, before[1]!);
    await vscode.window.showTextDocument(source);
    await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', source);
    const input = renameRequest.parse({
      path: source.fsPath,
      line: 1,
      column: 14,
      newName: 'shippingRate',
      paths: [source.fsPath, usage.fsPath],
    });
    const scope = {
      cwd: root.fsPath,
      privateRoot: path.join(root.fsPath, '.rename-private'),
      signal: new AbortController().signal,
      valid: () => true,
    };
    const apply = () =>
      renameWorkspace(input, scope, (image) =>
        journal.write('native-rename', image.path, image.content, scope.signal, image.before, {
          tool: 'rename',
        }),
      );
    const result = await renameWithFreshRetry(apply, source, usage, before);
    assert.equal(result.completed, 2);
    assert.match((await files.read(source.fsPath))!, /export const shippingRate/);
    assert.match((await files.read(usage.fsPath))!, /shippingRate \* 3/);
    const reopened = new ReviewJournal(
      files,
      new PathGuard([root.fsPath]),
      async () => false,
      async () => {},
      JSON.parse(persisted),
    );
    for (const change of reopened.list()) await reopened.discard(change.id);
    assert.equal(await files.read(source.fsPath), before[0]);
    assert.equal(await files.read(usage.fsPath), before[1]);
    console.log(
      'PASS: native TypeScript cross-file rename enters durable review and Discard restores both files.',
    );
  } finally {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.workspace.fs.delete(source, { recursive: false, useTrash: false });
    await vscode.workspace.fs.delete(usage, { recursive: false, useTrash: false });
  }
}
