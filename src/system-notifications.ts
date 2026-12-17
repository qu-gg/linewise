import type { AttentionKind } from './attention.js';

export interface SystemNotificationPayload {
  title: string;
  body: string;
}

export interface NotificationProcess {
  once(event: 'error', listener: (error: Error) => void): NotificationProcess;
  once(event: 'close', listener: (code: number | null) => void): NotificationProcess;
  kill(): boolean;
}

export type NotificationSpawn = (command: string, args: string[]) => NotificationProcess;
export type SystemDelivery = 'delivered' | 'failed' | 'unsupported';
export type SystemNotifier = (payload: SystemNotificationPayload) => Promise<SystemDelivery>;

export const NOTIFICATION_TIMEOUT_MS = 5000;

const payloads: Record<AttentionKind, SystemNotificationPayload> = {
  approval: { title: 'Linewise', body: 'Need approval' },
  questions: { title: 'Linewise', body: 'Has questions' },
  finished: { title: 'Linewise', body: 'Session finished' },
};

// OS notification history and lock screens are outside Linewise's control.
// These strings are the complete payload; no session, command, question,
// workspace, model, error or host text may be added.
export function systemPayload(kind: AttentionKind): SystemNotificationPayload {
  return payloads[kind];
}

export function notificationCommand(
  platform: NodeJS.Platform | string,
  payload: SystemNotificationPayload,
): { command: string; args: string[] } | undefined {
  if (platform !== 'linux') return undefined;
  return {
    command: 'notify-send',
    args: [
      '--app-name=Linewise',
      '--urgency=normal',
      '--expire-time=8000',
      '--',
      payload.title,
      payload.body,
    ],
  };
}

export function runNotification(
  spawn: NotificationSpawn,
  command: string,
  args: string[],
  timeoutMs = NOTIFICATION_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    let child: NotificationProcess | undefined;
    let settled = false;
    const finish = (delivered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!delivered && child) {
        try {
          child.kill();
        } catch {
          // The helper already exited.
        }
      }
      resolve(delivered);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      child = spawn(command, args);
    } catch {
      finish(false);
      return;
    }
    child.once('error', () => finish(false));
    child.once('close', (code) => finish(code === 0));
  });
}

export function deliverSystemNotification(
  spawn: NotificationSpawn,
  platform: NodeJS.Platform | string,
  payload: SystemNotificationPayload,
): Promise<SystemDelivery> {
  const command = notificationCommand(platform, payload);
  if (!command) return Promise.resolve('unsupported');
  return runNotification(spawn, command.command, command.args).then((delivered) =>
    delivered ? 'delivered' : 'failed',
  );
}
