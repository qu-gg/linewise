import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  ContextAttachments,
  browserContextSnapshot,
  contextSnapshot,
  imageContextSnapshot,
} from '../context.js';
import { imagePayload, decodeImage, imageSchema } from '../image-policy.js';
import { promptBlocks } from '../prompt-blocks.js';
import { AttachmentStore } from '../attachment-store.js';
import { encodedImageBytes, MAX_IMAGE_BYTES } from '../attachment-policy.js';

test('explicit context is bounded, immutable, session-scoped and removable only by its opaque identity', async () => {
  const context = new ContextAttachments();
  const first = contextSnapshot('selection', 'file.txt:1', 'file:///file.txt', 'unsaved text');
  await context.add('one', [first]);
  first.text = 'later editor edit';
  const snapshot = context.list('one')[0]!;
  assert.equal(snapshot.text, 'unsaved text');
  snapshot.text = 'mutated caller';
  assert.equal(context.list('one')[0]!.text, 'unsaved text');
  assert.deepEqual(context.list('two'), []);
  assert.throws(() => context.remove('two', snapshot.id!), /session/);
  assert.throws(
    () => contextSnapshot('resource', 'remote', 'https://example.com', 'text'),
    /selected/,
  );
  assert.throws(() => contextSnapshot('file', 'binary', 'file:///binary', '\0'), /smaller text/);
  assert.throws(
    () => contextSnapshot('file', 'huge', 'file:///huge', 'x'.repeat(5 * 1024 * 1024 + 1)),
    /smaller/,
  );
  await context.add('one', [
    contextSnapshot('selection', 'file.txt:1', 'file:///file.txt', 'replacement'),
  ]);
  assert.equal(context.list('one').length, 1);
  const saved = context.list('one');
  await assert.rejects(
    context.set(
      'one',
      Array.from({ length: 9 }, (_, index) =>
        contextSnapshot('file', `${index}.txt`, `file:///${index}.txt`, 'text'),
      ),
    ),
    /8/,
  );
  assert.deepEqual(context.list('one'), saved);
  context.remove('one', saved[0]!.id!);
  assert.deepEqual(context.list('one'), []);
  context.clear('one');
  assert.equal((await promptBlocks('hello', saved)).length, 2);
});

test('image context captures immutable bytes, sends actual image blocks and replays snapshots after removal', async () => {
  const context = new ContextAttachments();
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
  const snapshot = imageContextSnapshot(
    'chart.png',
    'file:///chart.png',
    imagePayload('image/png', bytes),
  );
  await context.add('owner', [snapshot]);
  const captured = context.capture('owner');
  bytes.fill(0);
  snapshot.image!.data = 'changed after selection';
  const saved = context.list('owner')[0]!;
  const blocks = await promptBlocks('Inspect this snapshot', captured);
  assert.equal(blocks[2]!.type, 'image');
  assert.equal((blocks[2] as { mimeType: string }).mimeType, 'image/png');
  assert.deepEqual(
    decodeImage(saved.image!),
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]),
  );
  context.remove('owner', saved.id!);
  assert.deepEqual(context.list('owner'), []);
  assert.deepEqual(
    (await promptBlocks('replay', context.capture('owner', captured))).slice(1),
    blocks.slice(1),
  );
  assert.deepEqual(context.list('other'), []);
  await context.restore('owner', { attachments: captured }, true);
  assert.deepEqual(context.list('owner')[0]!.image, saved.image);
});

test('large text and image attachments persist as private artifacts and resolve into prompt blocks', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vs-omp-attachment-'));
  try {
    const context = new ContextAttachments(new AttachmentStore(root));
    const text = 'x'.repeat(128_001);
    await context.add('owner', [contextSnapshot('file', 'large.txt', 'file:///large.txt', text)]);
    const stagedText = context.list('owner')[0]!;
    assert.equal(stagedText.artifact?.kind, 'text');
    assert.ok(stagedText.text.length < 1_000);
    const textPayload = await context.payload(stagedText);
    assert.equal(textPayload.text, text);
    const blocks = await promptBlocks('prompt', [{ uri: stagedText.uri, ...textPayload }]);
    assert.equal((blocks[1] as { resource: { text: string } }).resource.text, text);

    const png = Buffer.alloc(1024 * 1024);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
    await context.add('owner', [
      imageContextSnapshot('large.png', 'file:///large.png', imagePayload('image/png', png)),
    ]);
    const stagedImage = context.list('owner')[1]!;
    assert.equal(stagedImage.artifact?.kind, 'image');
    assert.equal(stagedImage.image, undefined);
    const imagePayloadValue = await context.payload(stagedImage);
    assert.deepEqual(decodeImage(imagePayloadValue.image!), png);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('browser snapshots and missing artifact storage fail closed without mutating context', async () => {
  const context = new ContextAttachments();
  const browser = browserContextSnapshot({
    pageId: 'page-1',
    url: 'https://example.com/',
    selector: '#target',
    label: 'Target',
    tag: 'div',
    text: 'bounded page text',
    revision: 1,
    untrusted: true,
  });
  await context.add('owner', [browser]);
  const saved = context.list('owner')[0]!;
  assert.equal((await context.payload(saved)).text, saved.text);
  const huge = 'x'.repeat(128_001);
  await assert.rejects(
    new ContextAttachments().add('owner', [
      contextSnapshot('file', 'huge.txt', 'file:///huge.txt', huge),
    ]),
    /private artifact storage/,
  );
  const png = Buffer.alloc(1024 * 1024);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  await assert.rejects(
    new ContextAttachments().add('owner', [
      imageContextSnapshot('huge.png', 'file:///huge.png', imagePayload('image/png', png)),
    ]),
    /private artifact storage/,
  );
  const root = await mkdtemp(path.join(tmpdir(), 'vs-omp-context-bad-'));
  try {
    const stored = new ContextAttachments(new AttachmentStore(root));
    await stored.add('owner', [contextSnapshot('file', 'large.txt', 'file:///large.txt', huge)]);
    const text = stored.list('owner')[0]!;
    await assert.rejects(
      stored.add('owner', [{ ...text, image: imagePayload('image/png', png) }]),
      /Text artifact cannot contain an image payload/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('image snapshots enforce MIME, canonical data, decoded and aggregate limits without weakening text limits', async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const type of ['image/svg+xml', 'text/html', 'image/gif'])
    assert.throws(() => imagePayload(type, png));
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(20 * 1024 * 1024 + 1), Buffer.from('not PNG')])
    assert.throws(() => imagePayload('image/png', bytes));
  assert.equal(
    imageSchema.safeParse({ mimeType: 'image/png', data: png.toString('base64') + '\n' }).success,
    false,
  );
  assert.throws(
    () =>
      decodeImage({
        mimeType: 'image/png',
        data: 'a'.repeat(encodedImageBytes(MAX_IMAGE_BYTES) + 1),
      }),
    /encoded limit/,
  );
  const root = await mkdtemp(path.join(tmpdir(), 'vs-omp-context-'));
  try {
    const context = new ContextAttachments(new AttachmentStore(root));
    const large = Buffer.alloc(8 * 1024 * 1024);
    png.copy(large);
    const image = imagePayload('image/png', large);
    const first = imageContextSnapshot('first.png', 'file:///first.png', image);
    await context.add('owner', [
      first,
      imageContextSnapshot('second.png', 'file:///second.png', image),
    ]);
    await assert.rejects(
      context.add('owner', [
        imageContextSnapshot(
          'third.png',
          'file:///third.png',
          imagePayload('image/png', Buffer.concat([png, Buffer.alloc(3 * 1024 * 1024)])),
        ),
      ]),
      /24 MiB/,
    );
    assert.equal(context.list('owner').length, 2);
    await assert.rejects(
      context.add('owner', [{ ...first, kind: 'file' }]),
      /requires an image|must agree/,
    );
    await assert.rejects(
      context.add('owner', [{ ...first, image: undefined, artifact: undefined }]),
      /missing/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
