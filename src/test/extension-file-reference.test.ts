import test from 'node:test';
import assert from 'node:assert/strict';
import { symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FileType, fixture, seedFile, Uri } from './vscode-fixture.js';
import { setup } from './extension-setup.js';

function lastOpen() {
  return fixture.commandCalls.filter((call) => call.id === 'vscode.open').at(-1)!;
}

test('chat file references open workspace files at the requested position', async (context) => {
  const host = await setup(context);
  const file = path.join(host.root, 'src', 'foo.ts');
  const spaced = path.join(host.root, 'media', 'My File.ts');
  seedFile(file, 'const value = 1;\n');
  seedFile(spaced, 'spaced\n');

  await host.request({ type: 'link', href: '#file:src/foo.ts:12:3' });
  const call = lastOpen();
  assert.equal((call.args[0] as Uri).path, file);
  const options = call.args[1] as {
    preview: boolean;
    selection: { start: { line: number; character: number } };
  };
  assert.equal(options.preview, true);
  assert.equal(options.selection.start.line, 11);
  assert.equal(options.selection.start.character, 2);

  await host.request({ type: 'link', href: '#file:media/My File.ts' });
  assert.equal((lastOpen().args[0] as Uri).path, spaced);
  assert.deepEqual(lastOpen().args[1], { preview: true });
});

test('chat file references reject traversal, directories, missing files and invalid positions', async (context) => {
  const host = await setup(context);
  seedFile(path.join(host.root, 'src', 'directory.ts'), '', FileType.Directory);

  await assert.rejects(
    host.request({ type: 'link', href: '#file:../outside.ts' }),
    /Only workspace files/,
  );
  await assert.rejects(
    host.request({
      type: 'link',
      href: `#file:${path.join(host.directory, 'outside.ts')}`,
    }),
    /Only workspace files/,
  );
  await assert.rejects(
    host.request({ type: 'link', href: '#file:src/directory.ts' }),
    /not available/,
  );
  await assert.rejects(
    host.request({ type: 'link', href: '#file:src/missing.ts' }),
    /not available/,
  );
  await assert.rejects(
    host.request({ type: 'link', href: '#file:src/missing.ts:0' }),
    /Invalid file reference/,
  );
});

test('chat file references refuse a workspace symlink that escapes the root', async (context) => {
  const host = await setup(context);
  const outside = path.join(host.directory, 'outside-link.ts');
  await writeFile(outside, 'outside\n');
  const link = path.join(host.root, 'escape.ts');
  await symlink(outside, link);
  seedFile(link, 'outside\n');
  await assert.rejects(
    host.request({ type: 'link', href: '#file:escape.ts' }),
    /Only workspace files/,
  );
});
