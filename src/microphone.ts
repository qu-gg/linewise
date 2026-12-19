import { spawn, type ChildProcess } from 'node:child_process';
import type { SpeechRecorder } from './speech-contract.js';
import { replaceControlCharacters } from './speech-text.js';

export interface RecorderCommand {
  command: string;
  args: string[];
}

export interface MicrophoneOptions {
  candidates?: RecorderCommand[];
  spawn?: typeof spawn;
  probeMs?: number;
}

const PROBE_MS = 1800;

export function linuxRecorderCandidates(): RecorderCommand[] {
  return [
    {
      command: 'parecord',
      args: [
        '--raw',
        '--format=s16le',
        '--rate=16000',
        '--channels=1',
        '--device=@DEFAULT_SOURCE@',
        '--latency-msec=50',
        '--process-time-msec=20',
      ],
    },
    {
      command: 'arecord',
      args: ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'raw'],
    },
    {
      command: 'ffmpeg',
      args: [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'pulse',
        '-i',
        'default',
        '-f',
        's16le',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-',
      ],
    },
    {
      command: 'ffmpeg',
      args: [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'alsa',
        '-i',
        'default',
        '-f',
        's16le',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-',
      ],
    },
  ];
}

function failureDetail(stderr: string): string {
  const text = replaceControlCharacters(stderr).replace(/\s+/g, ' ').trim().slice(0, 300);
  return text ? `: ${text}` : '';
}

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return `signal ${signal}`;
  if (code !== null) return `code ${code}`;
  return 'unknown status';
}

export async function startMicrophoneRecorder(
  onAudio: (chunk: Buffer) => void,
  onError: (error: Error) => void,
  options: MicrophoneOptions = {},
): Promise<SpeechRecorder> {
  const candidates = options.candidates ?? linuxRecorderCandidates();
  const spawnFn = options.spawn ?? spawn;
  const failures: string[] = [];
  for (const candidate of candidates) {
    try {
      return await startCandidate(
        candidate,
        onAudio,
        onError,
        spawnFn,
        options.probeMs ?? PROBE_MS,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${candidate.command}: ${message}`);
    }
  }
  throw new Error(
    `Local dictation could not open a microphone input (${failures.join('; ') || 'no Linux recorder command found'}). Install PulseAudio/PipeWire tools (parecord), ALSA utilities (arecord), or ffmpeg and check that an audio input is available.`,
  );
}

function delayWithCleanup(ms: number): { promise: Promise<boolean>; dispose: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  return { promise, dispose: () => timer && clearTimeout(timer) };
}

function startCandidate(
  candidate: RecorderCommand,
  onAudio: (chunk: Buffer) => void,
  onError: (error: Error) => void,
  spawnFn: typeof spawn,
  probeMs: number,
): Promise<SpeechRecorder> {
  return new Promise<SpeechRecorder>((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawnFn(candidate.command, candidate.args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
        windowsHide: true,
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    const stdout = child.stdout;
    const stderr = child.stderr;
    child.on('error', () => {});
    if (!stdout || !stderr) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore cleanup failure for an unusable child.
      }
      reject(new Error('recorder did not provide audio pipes'));
      return;
    }

    let stderrText = '';
    let settled = false;
    let failed = false;
    let stopping = false;
    let closed = false;
    let closeResolve: (() => void) | undefined;
    const closePromise = new Promise<void>((resolveClose) => {
      closeResolve = resolveClose;
    });

    const signalChild = (signal: NodeJS.Signals) => {
      if (child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // Fall back to the direct child when its process group is already gone.
        }
      }
      try {
        child.kill(signal);
      } catch {
        // Ignore a child that already exited.
      }
    };

    const waitClose = async (ms: number): Promise<boolean> => {
      if (closed) return true;
      const wait = delayWithCleanup(ms);
      try {
        return await Promise.race([closePromise.then(() => true), wait.promise]);
      } finally {
        wait.dispose();
      }
    };

    const stopChild = async (initial: NodeJS.Signals): Promise<void> => {
      if (closed) return;
      stopping = true;
      signalChild(initial);
      if (await waitClose(1200)) return;
      signalChild('SIGKILL');
      if (await waitClose(1200)) return;
      throw new Error('Microphone recorder did not stop.');
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      failed = true;
      stopping = true;
      signalChild('SIGKILL');
      reject(new Error(`no audio data received${failureDetail(stderrText)}`));
    }, probeMs);

    const rejectBeforeStart = (error: Error) => {
      if (settled) return;
      settled = true;
      failed = true;
      stopping = true;
      clearTimeout(timer);
      signalChild('SIGKILL');
      reject(error);
    };

    stdout.on('data', (chunk: Buffer) => {
      if (!chunk.length || failed) return;
      if (!settled) {
        try {
          onAudio(chunk);
        } catch (error) {
          rejectBeforeStart(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({
          stop: () => stopChild('SIGINT'),
          cancel: () => stopChild('SIGKILL'),
        });
        return;
      }
      try {
        onAudio(chunk);
      } catch (error) {
        if (!stopping) onError(error instanceof Error ? error : new Error(String(error)));
        void stopChild('SIGKILL').catch(() => {});
      }
    });

    stderr.on('data', (chunk: Buffer) => {
      stderrText = (stderrText + chunk.toString('utf8')).slice(-4000);
    });

    child.once('error', (error) => {
      const failure = error instanceof Error ? error : new Error(String(error));
      if (!settled) {
        rejectBeforeStart(failure);
        return;
      }
      if (!stopping) onError(failure);
    });

    child.once('close', (code, signal) => {
      closed = true;
      closeResolve?.();
      if (!settled) {
        clearTimeout(timer);
        rejectBeforeStart(
          new Error(
            `${candidate.command} exited (${describeExit(code, signal)})${failureDetail(stderrText)}`,
          ),
        );
        return;
      }
      if (!failed && !stopping)
        onError(
          new Error(
            `Microphone recorder stopped unexpectedly (${describeExit(code, signal)})${failureDetail(stderrText)}`,
          ),
        );
    });
  });
}
