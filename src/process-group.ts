const CLEANUP_TIMEOUT_MS = 1000;
const CLEANUP_POLL_MS = 10;

export function processGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export async function waitForProcessGroupExit(
  pgid: number,
  alive: (pgid: number) => boolean = processGroupAlive,
  timeoutMs = CLEANUP_TIMEOUT_MS,
  pollMs = CLEANUP_POLL_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (alive(pgid)) {
    if (Date.now() >= deadline)
      throw new Error('Terminal process group did not exit before the cleanup deadline.');
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
export async function settleProcessGroup(
  pid: number | undefined,
  alive: (pgid: number) => boolean = processGroupAlive,
  timeoutMs = CLEANUP_TIMEOUT_MS,
): Promise<unknown> {
  if (!pid) return undefined;
  try {
    await waitForProcessGroupExit(pid, alive, timeoutMs);
    return undefined;
  } catch (error) {
    return error;
  }
}
