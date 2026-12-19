export interface DecodedPcmChunk {
  samples: Float32Array;
  carry: Buffer | undefined;
}

/** Decode signed 16-bit little-endian mono PCM at 16 kHz into normalized floats. */
export function decodePcm16Le(chunk: Buffer, carry?: Buffer): DecodedPcmChunk {
  if (!chunk.length && !carry?.length) return { samples: new Float32Array(0), carry: undefined };
  const combined = carry?.length ? Buffer.concat([carry, chunk]) : chunk;
  const usable = combined.length & ~1;
  const carryOut = combined.length % 2 === 0 ? undefined : Buffer.from(combined.subarray(usable));
  const samples = new Float32Array(usable / 2);
  for (let offset = 0, index = 0; offset < usable; offset += 2, index += 1)
    samples[index] = combined.readInt16LE(offset) / 32768;
  return { samples, carry: carryOut };
}
