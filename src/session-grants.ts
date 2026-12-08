import path from 'node:path';
import type { SessionGrantsPolicy, WriteGrant } from './review-types.js';
import { cleanAbsolute, insidePath } from './review-types.js';

export interface SessionGrantsPresentation {
  readSession: boolean;
  tempWriteSession: boolean;
  writeSession: boolean;
  commandsSession: boolean;
  browserSession: boolean;
  tempRoot: string | null;
}

function normalizedRoot(value: string | undefined): string | null {
  // `path.resolve` additionally strips trailing separators, so `/tmp/` and
  // `/tmp` compare as the same canonical root (`/` stays `/`).
  return value && cleanAbsolute(value) ? path.resolve(value) : null;
}

export class ActiveGrants implements SessionGrantsPolicy {
  constructor(private readonly current: () => SessionGrants | undefined) {}

  readAllowed(): boolean {
    return this.current()?.readAllowed() ?? false;
  }

  grantRead(): void {
    this.current()?.grantRead();
  }

  grantWrite(grant: WriteGrant, tempRoot?: string): void {
    this.current()?.grantWrite(grant, tempRoot);
  }

  writeAllowed(canonicalPath: string, tempRoot?: string): boolean {
    return this.current()?.writeAllowed(canonicalPath, tempRoot) ?? false;
  }
  commandsAllowed(): boolean {
    return this.current()?.commandsAllowed() ?? false;
  }

  grantCommands(): void {
    this.current()?.grantCommands();
  }

  browserAllowed(): boolean {
    return this.current()?.browserAllowed() ?? false;
  }

  grantBrowser(): void {
    this.current()?.grantBrowser();
  }

  revokeBrowser(): void {
    this.current()?.revokeBrowser();
  }

  presentation(): SessionGrantsPresentation {
    return (
      this.current()?.presentation() ?? {
        readSession: false,
        tempWriteSession: false,
        writeSession: false,
        commandsSession: false,
        browserSession: false,
        tempRoot: null,
      }
    );
  }

  clear(): void {
    this.current()?.clear();
  }
}

export class SessionGrants implements SessionGrantsPolicy {
  private sessionId: string | null = null;
  private owner: string | null = null;
  private read = false;
  private write: WriteGrant | null = null;
  private root: string | null = null;
  private commands = false;
  private browser = false;

  bind(sessionId: string, owner: string): void {
    if (!sessionId || !owner) {
      this.sessionId = null;
      this.owner = null;
      this.reset();
      return;
    }
    if (sessionId === this.sessionId && owner === this.owner) return;
    this.sessionId = sessionId;
    this.owner = owner;
    this.reset();
  }

  clear(): void {
    this.sessionId = null;
    this.owner = null;
    this.reset();
  }

  readAllowed(): boolean {
    return this.bound() && this.read;
  }

  grantRead(): void {
    if (this.bound()) this.read = true;
  }

  grantWrite(grant: WriteGrant, tempRoot?: string): void {
    if (!this.bound()) return;
    if (grant === 'all') {
      this.write = 'all';
      this.root = null;
      return;
    }
    if (this.write === 'all') return;
    const root = normalizedRoot(tempRoot);
    this.write = 'temp';
    this.root = root ?? this.root;
  }

  writeAllowed(canonicalPath: string, tempRoot?: string): boolean {
    if (!this.bound()) return false;
    if (this.write === 'all') return cleanAbsolute(canonicalPath);
    if (this.write !== 'temp') return false;
    const requested = normalizedRoot(tempRoot);
    if (this.root && requested && this.root !== requested) return false;
    const root = this.root ?? requested;
    return root !== null && insidePath(root, canonicalPath);
  }

  commandsAllowed(): boolean {
    return this.bound() && this.commands;
  }

  grantCommands(): void {
    if (this.bound()) this.commands = true;
  }

  browserAllowed(): boolean {
    return this.bound() && this.browser;
  }

  grantBrowser(): void {
    if (this.bound()) this.browser = true;
  }

  revokeBrowser(): void {
    this.browser = false;
  }

  presentation(): SessionGrantsPresentation {
    const active = this.bound();
    return {
      readSession: active && this.read,
      tempWriteSession: active && this.write === 'temp',
      writeSession: active && this.write === 'all',
      commandsSession: active && this.commands,
      browserSession: active && this.browser,
      tempRoot: active && this.write === 'temp' ? this.root : null,
    };
  }

  private bound(): boolean {
    return this.sessionId !== null && this.owner !== null;
  }

  private reset(): void {
    this.read = false;
    this.write = null;
    this.root = null;
    this.commands = false;
    this.browser = false;
  }
}
