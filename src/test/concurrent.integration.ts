import assert from 'node:assert/strict';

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
  assert.equal(api.status()!.sessionId, second);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'disconnect' });
  assert.equal(api.status()!.sessionId, third);
  assert.equal(api.status()!.connected, true);
  await request({ type: 'disconnect' });
  assert.equal(api.status()!.connected, false);
  console.log(
    'PASS: native scripted OMP starts three independent children with one New Session control, focuses a live background session, and disconnects each without stopping the others.',
  );
}
