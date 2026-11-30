import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

export async function notRunning(
  pid: number,
  readStatus: (file: string, encoding: 'utf8') => Promise<string> = readFile,
): Promise<void> {
  try {
    assert.match(await readStatus(`/proc/${pid}/stat`, 'utf8'), /\) [ZX] /);
  } catch (error) {
    if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
}

export async function eventuallyNotRunning(pid: number): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await notRunning(pid);
      return;
    } catch (error) {
      if (attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
