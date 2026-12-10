import { shellRequest } from './shell-policy.js';

const SHELL_FIELDS = new Set([
  'action',
  'jobId',
  'command',
  'i',
  'timeout',
  'cwd',
  'pty',
  'visibility',
  'runtime',
  'waitMs',
]);
const SHELL_ACTIONS = new Set(['run', 'start', 'output', 'wait', 'stop', 'reveal', 'takeover']);

function shapeReason(action: string, input: Record<string, unknown>): string | undefined {
  if (!SHELL_ACTIONS.has(action))
    return `Unknown bash action ${JSON.stringify(action)}; use run, start, output, wait, stop, reveal or takeover.`;
  const unknown = Object.keys(input).filter((key) => !SHELL_FIELDS.has(key));
  if (unknown.length)
    return `Unknown bash field(s) ${unknown.map((key) => JSON.stringify(key)).join(', ')}.`;
}

function controlReason(action: string, input: Record<string, unknown>): string | undefined {
  if (typeof input.jobId !== 'string' || !input.jobId)
    return `Action "${action}" requires the owned "jobId" returned by start.`;
  if ('waitMs' in input)
    return `Action "${action}" accepts no waitMs; use action "output" (or "start" for initial output) with waitMs.`;
}

function controlFieldsReason(action: string, input: Record<string, unknown>): string | undefined {
  return shellRequest.safeParse(input).success
    ? undefined
    : `Invalid fields for action "${action}"; allowed: "jobId"${
        action === 'output' || action === 'stop' ? ', "waitMs"' : ''
      }, plus optional ignored run fields.`;
}

function timeoutReason(input: Record<string, unknown>): string | undefined {
  if (
    input.timeout !== undefined &&
    input.timeout !== null &&
    (typeof input.timeout !== 'number' ||
      !Number.isFinite(input.timeout) ||
      input.timeout < 0 ||
      input.timeout > 120)
  )
    return '"timeout" must be 0-120 seconds; 0, null or omission means no deadline.';
}

function commandReason(
  action: 'run' | 'start',
  input: Record<string, unknown>,
): string | undefined {
  if (typeof input.command !== 'string' || !input.command.trim())
    return `Action "${action}" requires a non-empty "command"; job control uses output, wait or stop with a "jobId".`;
  if (input.command.length > 65536)
    return 'A bounded explicit shell command is required (65536 characters max).';
  if ('jobId' in input)
    return 'Do not pass "jobId" with run/start; use the jobId returned by start with output, wait or stop.';
  if (action === 'run' && 'waitMs' in input)
    return '"waitMs" is accepted only with action "start" or "output".';
  return timeoutReason(input);
}

function runFieldsReason(input: Record<string, unknown>): string | undefined {
  return shellRequest.safeParse(input).success
    ? undefined
    : 'Use run/start with a plain workspace cwd, an optional 0-120 second timeout (0/null/omission means no deadline) and no PTY, or output/wait/stop with an owned jobId. Native service, async and unknown arguments are disabled.';
}

export function shellReason(input: Record<string, unknown>): string | undefined {
  if (process.platform !== 'linux') return 'Shell execution is supported only on Linux.';
  const action = typeof input.action === 'string' ? input.action : 'run';
  const shape = shapeReason(action, input);
  if (shape) return shape;
  if (action !== 'run' && action !== 'start') {
    const control = controlReason(action, input);
    if (control) return control;
    return controlFieldsReason(action, input);
  }
  const command = commandReason(action === 'start' ? 'start' : 'run', input);
  if (command) return command;
  return runFieldsReason(input);
}
