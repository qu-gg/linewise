import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';

async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, description);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export async function nativeConcurrentSessions(
  api: Awaited<ReturnType<typeof import('../extension.js').activate>>,
): Promise<void> {
  const request = (message: object) => api.request!({ v: 1, ...message });
  while (api.status()!.connected) await request({ type: 'disconnect' });
  await request({ type: 'new' });
  const first = api.status()!.sessionId;
  assert.ok(first);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'new' });
  const second = api.status()!.sessionId;
  assert.ok(second);
  assert.notEqual(second, first);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'new' });
  const third = api.status()!.sessionId;
  assert.ok(third);
  assert.ok(third !== first && third !== second);
  assert.equal(
    (api.status()!.sessions as { connected?: boolean }[]).filter((session) => session.connected)
      .length,
    3,
  );
  await request({ type: 'openSession', id: first });
  assert.equal(api.status()!.sessionId, first);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'disconnect' });
  await request({ type: 'disconnect' });
  assert.equal(api.status()!.sessionId, third);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'disconnect' });
  assert.equal(api.status()!.connected, false);
  console.log(
    'PASS: native scripted OMP starts three independent children with one New Session control, focuses a live background session, and disconnects each without stopping the others.',
  );

  const previousBash = process.env.VS_OMP_FIXTURE_BASH;
  const gate = `${process.env.VS_OMP_FIXTURE_CONTEXT!}.background-release`;
  await rm(gate, { force: true });
  process.env.VS_OMP_FIXTURE_BASH = `while [ ! -f ${JSON.stringify(gate)} ]; do sleep 0.05; done; printf NATIVE_BACKGROUND_OUTPUT`;
  try {
    await request({ type: 'new' });
    const background = api.status()!.sessionId!;
    await request({ type: 'permissions', mode: 'yolo', confirmed: true });
    const running = request({ type: 'prompt', text: 'BASH_FIXTURE' });
    const listed = (id: string) =>
      api.status()!.sessions.find((session) => session.id === id) as
        { running?: boolean; turns?: number } | undefined;
    await waitFor(() => listed(background)?.running === true, 'background prompt did not start');
    await request({ type: 'new' });
    const focused = api.status()!.sessionId!;
    assert.notEqual(focused, background);
    assert.equal(api.status()!.sessionId, focused);
    assert.equal(api.status()!.turns.length, 0);
    assert.equal(listed(background)?.running, true);
    await writeFile(gate, 'release', { mode: 0o600 });
    await running;
    const completed = api.storedState!().sessions.find((session) => session.id === background)!;
    const turn = completed.turns.at(-1)!;
    assert.equal(turn.status, 'completed');
    assert.ok(turn.blocks.some((block) => block.kind === 'tool' && block.status === 'completed'));
    assert.equal(listed(background)?.running, false);
    assert.equal(listed(background)?.turns, 1);
    assert.equal(api.status()!.sessionId, focused);
    assert.equal(api.status()!.turns.length, 0);

    await request({ type: 'openSession', id: background });
    assert.equal(api.status()!.turns.at(-1)!.status, 'completed');
    console.log(
      'PASS: a background live session keeps executing a tool and records its turn while another session stays focused.',
    );
  } finally {
    await rm(gate, { force: true });
    if (previousBash === undefined) delete process.env.VS_OMP_FIXTURE_BASH;
    else process.env.VS_OMP_FIXTURE_BASH = previousBash;
    while (api.status()!.connected) await request({ type: 'disconnect' });
  }
}
