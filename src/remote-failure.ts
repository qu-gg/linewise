import { safeError } from './acp.js';
import type { HostView } from './host-view.js';

export function remoteFailure(view: HostView, action: string, error: unknown): Error {
  if (view.host().kind === 'local') throw error;
  return new Error(`${action} on ${view.hostLabel()}: ${safeError(error)}`, { cause: error });
}
