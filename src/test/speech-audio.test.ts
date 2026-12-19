import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePcm16Le } from '../speech-audio.js';

test('PCM16 decoding preserves samples across odd chunk boundaries', () => {
  const values = [1, -1, 16_384, -32_768, 32_767, 0];
  const raw = Buffer.alloc(values.length * 2);
  values.forEach((value, index) => raw.writeInt16LE(value, index * 2));
  const first = decodePcm16Le(raw.subarray(0, 5));
  assert.equal(first.samples.length, 2);
  assert.equal(first.carry?.length, 1);
  const second = decodePcm16Le(raw.subarray(5), first.carry);
  assert.equal(second.samples.length, 4);
  assert.equal(second.carry, undefined);
  const all = [...first.samples, ...second.samples];
  assert.equal(all.length, values.length);
  for (let index = 0; index < values.length; index += 1)
    assert.ok(Math.abs(all[index]! - values[index]! / 32_768) < 1e-6);
});

test('empty PCM chunks keep an existing carry and produce no samples', () => {
  const carry = Buffer.from([1]);
  const decoded = decodePcm16Le(Buffer.alloc(0), carry);
  assert.equal(decoded.samples.length, 0);
  assert.deepEqual(decoded.carry, carry);
  assert.notEqual(decoded.carry, carry);
});
