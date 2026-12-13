import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { interact, navigationTimeout, type BrowserInteraction } from './browser-action.js';
import {
  DEFAULT_BROWSER_INTERACTION_TIMEOUT_MS,
  DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS,
  browserRequest,
} from './browser-policy.js';
import type { BrowserPageRequest, BrowserRequest } from './browser-policy.js';
import { findInPage, pageAccessibility, pageSelection } from './browser-inspect.js';
import { agentScreenshot, viewImage } from './browser-image.js';
import { startPageFrames } from './browser-capture.js';
import {
  browserUserAction,
  type BrowserAccessibility,
  type BrowserActionListener,
  type BrowserActionStatus,
  type BrowserFindResult,
  type BrowserFrameListener,
  type BrowserPreview,
  type BrowserUserAction,
} from './browser-live.js';

type LaunchOptions = Parameters<typeof chromium.launch>[0];
type Launch = (options: LaunchOptions) => Promise<Browser>;

export interface BrowserOptions {
  signal: AbortSignal;
  executablePath?: string;
  headless?: boolean;
  launch?: Launch;
  exists?: (target: string) => boolean;
  approve(request: BrowserRequest, signal: AbortSignal): Promise<boolean>;
  changed?: () => void;
  action?: BrowserActionListener;
}

export interface BrowserMirror {
  pageId: string;
  url: string;
  title: string;
  data: string;
  mimeType: 'image/png' | 'image/jpeg';
  revision: number;
  untrusted: true;
}
const SYSTEM_BROWSERS = [
  process.env.CHROME_PATH,
  process.env.BRAVE_PATH,
  '/usr/bin/brave-browser',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter((candidate): candidate is string => Boolean(candidate));

function missingExecutable(error: unknown): boolean {
  return error instanceof Error && /executable doesn't exist|enoent/i.test(error.message);
}

function unavailable(error: unknown, executable?: string): Error {
  const target = executable ? ` at ${executable}` : '';
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(
    `No usable Chromium executable${target} for OMP-owned Playwright pages. ` +
      'Set omp.browser.executablePath to an absolute Chromium, Chrome or Brave path, ' +
      `or install Playwright Chromium with "npx playwright-core install chromium-headless-shell". ${detail}`,
    { cause: error },
  );
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    function pageText() {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let text = '';
      let scanned = 0;
      while (walker.nextNode() && scanned++ < 4000 && text.length < 40000) {
        const parent = walker.currentNode.parentElement;
        if (parent?.closest('script,style,noscript,template,[hidden]')) continue;
        const value = walker.currentNode.textContent?.trim();
        if (value) text += `${value}\n`;
      }
      return { text: text.slice(0, 40000), limited: scanned >= 4000 || text.length >= 40000 };
    }
    function control(element: Element, index: number) {
      const id = element.id && element.id.length <= 100 ? `#${CSS.escape(element.id)}` : undefined;
      return {
        selector: id || `:is(a,button,input,select,textarea,[role]) >> nth=${index}`,
        tag: element.tagName.toLowerCase(),
        role: element.getAttribute('role')?.slice(0, 80),
        type: element.getAttribute('type')?.slice(0, 80),
        label: (element.getAttribute('aria-label') || element.textContent || '').slice(0, 200),
      };
    }
    const text = pageText();
    const controls = [];
    for (const element of document.querySelectorAll('a,button,input,select,textarea,[role]')) {
      if (controls.length >= 100) break;
      controls.push(control(element, controls.length));
    }
    return {
      text: text.text,
      controls,
      limited: text.limited || controls.length >= 100,
    };
  });
}

function safePageUrl(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('The page URL is not a safe HTTP(S) address.');
  url.username = '';
  url.password = '';
  return url.toString();
}

async function selectorRect(
  page: Page,
  selector: string | undefined,
): Promise<BrowserActionStatus['rect']> {
  if (!selector) return;
  try {
    const locator = page.locator(selector);
    if ((await locator.count()) !== 1) return;
    return (await locator.boundingBox()) ?? undefined;
  } catch {
    return;
  }
}

const SETTLE_GRACE_MS = 1_000;

function settleBudget(input: BrowserPageRequest): number {
  const timeout = 'timeoutMs' in input ? input.timeoutMs : undefined;
  if (['open', 'navigate', 'back', 'forward', 'reload'].includes(input.action))
    return (timeout ?? DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS) + SETTLE_GRACE_MS;
  if (['click', 'hover', 'fill', 'press', 'select'].includes(input.action))
    return (timeout ?? DEFAULT_BROWSER_INTERACTION_TIMEOUT_MS) + SETTLE_GRACE_MS;
  return 30_000;
}

function settleDeadline(
  input: BrowserPageRequest,
  expire: (error: Error) => void,
): { promise: Promise<never>; cancel(): void } {
  const limit = settleBudget(input);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(
        `Browser ${input.action} did not settle within ${limit} ms; the owned page was closed.`,
      );
      expire(error);
      reject(error);
    }, limit);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

function userKeyChord(input: Extract<BrowserUserAction, { action: 'key' }>): string {
  const modifiers = [
    input.ctrlKey ? 'Control' : undefined,
    input.metaKey ? 'Meta' : undefined,
    input.altKey ? 'Alt' : undefined,
    input.shiftKey ? 'Shift' : undefined,
  ].filter((value): value is string => Boolean(value));
  return [...modifiers, input.key === ' ' ? 'Space' : input.key].join('+');
}

async function pickPreview(
  page: Page,
  pageId: string,
  revision: number,
  x: number,
  y: number,
): Promise<BrowserPreview> {
  const result = await page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      if (!element) return { error: 'No element is visible at that point.' };
      const type = element.getAttribute('type')?.toLowerCase();
      if (element.tagName === 'INPUT' && (type === 'password' || type === 'file'))
        return { error: 'Password and file fields cannot be attached to chat.' };
      const selectorFor = (target: Element): string => {
        if (target.id) {
          const withId = `#${CSS.escape(target.id)}`;
          if (document.querySelectorAll(withId).length === 1) return withId;
        }
        const path: string[] = [];
        let current: Element | null = target;
        while (current && current.nodeType === Node.ELEMENT_NODE && path.length < 8) {
          let part = current.tagName.toLowerCase();
          if (current.id) {
            part += `#${CSS.escape(current.id)}`;
            path.unshift(part);
            break;
          }
          const parent: Element | null = current.parentElement;
          if (parent) {
            const sameTag = [...parent.children].filter(
              (child) => child.tagName === current!.tagName,
            );
            if (sameTag.length > 1) part += `:nth-of-type(${sameTag.indexOf(current) + 1})`;
          }
          path.unshift(part);
          current = parent;
        }
        return path.join(' > ');
      };
      const selector = selectorFor(element);
      const role = element.getAttribute('role')?.slice(0, 80);
      const text = (
        element.getAttribute('aria-label') ||
        element.textContent ||
        element.getAttribute('placeholder') ||
        element.getAttribute('name') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 8192);
      return {
        selector,
        tag: element.tagName.toLowerCase(),
        role,
        label: text.slice(0, 200) || element.tagName.toLowerCase(),
        text,
        unique: document.querySelectorAll(selector).length === 1,
      };
    },
    { x, y },
  );
  if ('error' in result) throw new Error(result.error);
  if (!result.unique) throw new Error('The selected element does not have a stable selector.');
  return {
    pageId,
    url: safePageUrl(page.url()),
    selector: result.selector,
    role: result.role,
    label: result.label,
    tag: result.tag,
    text: result.text,
    revision,
    untrusted: true,
  };
}

export class OwnedBrowser {
  private context?: BrowserContext;
  private launching?: Promise<Browser>;
  private readonly pages = new Map<string, Page>();
  private readonly messages = new Map<string, string[]>();
  private readonly frameStreams = new Map<string, () => Promise<void>>();
  private readonly titles = new Map<string, { url: string; title: string }>();
  private disposed = false;
  private busy = false;
  private closing?: Promise<void>;

  constructor(private readonly options: BrowserOptions) {}

  private assertCurrent(): void {
    this.options.signal.throwIfAborted();
    if (this.disposed) throw new Error('Owned browser has closed.');
  }

  private async launch(): Promise<Browser> {
    const launch = this.options.launch ?? chromium.launch.bind(chromium);
    const headless = this.options.headless ?? true;
    const executable = this.options.executablePath;
    try {
      return await launch({ executablePath: executable, headless });
    } catch (error) {
      if (!missingExecutable(error)) throw error;
      if (executable) throw unavailable(error, executable);
      const fallback = SYSTEM_BROWSERS.find(this.options.exists ?? existsSync);
      if (!fallback) throw unavailable(error);
      try {
        return await launch({ executablePath: fallback, headless });
      } catch (failure) {
        throw unavailable(failure, fallback);
      }
    }
  }

  private async start(): Promise<BrowserContext> {
    this.assertCurrent();
    if (this.context) return this.context;
    this.launching ??= this.launch();
    const browser = await this.launching;
    const context = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: 'block',
      viewport: { width: 1440, height: 900 },
    });
    context.setDefaultTimeout(0);
    context.setDefaultNavigationTimeout(0);
    await context.route('**/*', async (route) => {
      const parsed = browserRequest.safeParse({ action: 'open', url: route.request().url() });
      if (parsed.success) await route.continue();
      else await route.abort();
    });
    this.assertCurrent();
    this.context = context;
    return context;
  }

  private page(id: string): Page {
    const page = this.pages.get(id);
    if (!page || page.isClosed())
      throw new Error('No open page belongs to this session owner and pageId.');
    return page;
  }

  currentUrl(): string | undefined {
    for (const page of [...this.pages.values()].reverse()) if (!page.isClosed()) return page.url();
  }

  private async open(url: string, timeout: number, signal?: AbortSignal): Promise<string> {
    if (this.pages.size >= 4) throw new Error('At most four owned pages are allowed.');
    const context = await this.start();
    const page = await context.newPage();
    const pageId = randomUUID();
    const messages: string[] = [];
    const record = (text: string) => {
      messages.push(text.slice(0, 500));
      if (messages.length > 64) messages.shift();
    };
    this.pages.set(pageId, page);
    this.messages.set(pageId, messages);
    page.on('console', (message) => record(`${message.type()}: ${message.text()}`));
    page.on('pageerror', (error) => record(`error: ${error.message}`));
    page.on('requestfailed', (request) => record(`request failed: ${request.url()}`));
    page.on('popup', (popup) => {
      void popup.close().catch(() => {});
    });
    page.on('download', (download) => {
      void download.cancel().catch(() => {});
    });
    page.on('close', () => {
      this.pages.delete(pageId);
      this.messages.delete(pageId);
    });
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout, signal });
      this.options.changed?.();
      return JSON.stringify({
        pageId,
        url: page.url(),
        title: (await page.title()).slice(0, 1000),
        untrusted: true,
      });
    } catch (error) {
      await page.close();
      throw error;
    }
  }

  private async inspect(
    page: Page,
    input: BrowserRequest,
    signal: AbortSignal,
    allowPassword: boolean,
  ): Promise<unknown> {
    if (input.action === 'read') return { ...(await snapshot(page)), untrusted: true };
    if (input.action === 'console')
      return { messages: this.messages.get(input.pageId), untrusted: true };
    if (input.action === 'screenshot')
      return { data: await agentScreenshot(page), mimeType: 'image/png', untrusted: true };
    await this.change(page, input, signal, allowPassword);
    return {
      pageId: 'pageId' in input ? input.pageId : undefined,
      url: page.url(),
      untrusted: true,
    };
  }

  async mirror(revision: number): Promise<BrowserMirror | undefined> {
    const latest = [...this.pages].reverse().find(([, page]) => !page.isClosed());
    if (!latest) return;
    const [pageId, page] = latest;
    const image = await viewImage(page);
    return {
      pageId,
      url: page.url(),
      title: (await page.title()).slice(0, 1000),
      data: image.data,
      mimeType: image.mimeType,
      revision,
      untrusted: true,
    };
  }

  private async title(pageId: string, page: Page): Promise<string> {
    const url = page.url();
    const cached = this.titles.get(pageId);
    if (cached?.url === url) return cached.title;
    const title = (await page.title()).slice(0, 1000);
    this.titles.set(pageId, { url, title });
    return title;
  }

  async startFrames(pageId: string, listener: BrowserFrameListener): Promise<() => Promise<void>> {
    this.assertCurrent();
    const page = this.page(pageId);
    const previous = this.frameStreams.get(pageId);
    if (previous) await previous();
    let stop: () => Promise<void>;
    stop = await startPageFrames(
      page,
      pageId,
      { url: () => safePageUrl(page.url()), title: () => this.title(pageId, page) },
      listener,
      () => {
        if (this.frameStreams.get(pageId) === stop) this.frameStreams.delete(pageId);
      },
    );
    this.frameStreams.set(pageId, stop);
    return stop;
  }
  async preview(value: unknown): Promise<BrowserPreview> {
    this.assertCurrent();
    const input = browserUserAction.parse(value);
    if (input.action !== 'pick') throw new Error('The browser pick request is invalid.');
    const page = this.page(input.pageId);
    return pickPreview(page, input.pageId, input.revision, input.x, input.y);
  }

  async interactUser(value: unknown): Promise<void> {
    this.assertCurrent();
    const input = browserUserAction.parse(value);
    const page = this.page(input.pageId);
    try {
      switch (input.action) {
        case 'click':
          await page.mouse.click(input.x, input.y);
          break;
        case 'scroll':
          await page.mouse.move(input.x, input.y);
          await page.mouse.wheel(input.deltaX, input.deltaY);
          break;
        case 'key':
          if (input.key.length === 1 && !input.ctrlKey && !input.metaKey && !input.altKey)
            await page.keyboard.type(input.key);
          else await page.keyboard.press(userKeyChord(input));
          break;
        case 'back':
          await page.goBack({
            waitUntil: 'domcontentloaded',
            timeout: DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS,
          });
          break;
        case 'forward':
          await page.goForward({
            waitUntil: 'domcontentloaded',
            timeout: DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS,
          });
          break;
        case 'reload':
          await page.reload({
            waitUntil: 'domcontentloaded',
            timeout: DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS,
          });
          break;
        case 'viewport':
          await page.setViewportSize({ width: input.width, height: input.height });
          break;
        default:
          await this.interactRich(
            page,
            input as Extract<BrowserUserAction, { action: 'text' | 'drag' | 'find' }>,
          );
      }
    } finally {
      this.options.changed?.();
    }
  }

  private async interactRich(
    page: Page,
    input: Extract<BrowserUserAction, { action: 'text' | 'drag' | 'find' }>,
  ): Promise<void> {
    switch (input.action) {
      case 'text':
        await page.keyboard.insertText(input.text);
        return;
      case 'drag':
        await page.mouse.move(input.x1, input.y1);
        await page.mouse.down();
        await page.mouse.move(input.x2, input.y2);
        await page.mouse.up();
        return;
      case 'find':
        await this.find(page, input);
        return;
      default:
        throw new Error('Pick requests are handled by the preview path.');
    }
  }

  async selection(pageId: string): Promise<string> {
    this.assertCurrent();
    return pageSelection(this.page(pageId));
  }

  async accessibility(pageId: string): Promise<BrowserAccessibility> {
    this.assertCurrent();
    return pageAccessibility(this.page(pageId), pageId);
  }

  private async find(
    page: Page,
    input: Extract<BrowserUserAction, { action: 'find' }>,
  ): Promise<BrowserFindResult> {
    return findInPage(page, input);
  }

  private async change(
    page: Page,
    input: BrowserRequest,
    signal: AbortSignal,
    allowPassword: boolean,
  ): Promise<void> {
    switch (input.action) {
      case 'navigate':
        await page.goto(input.url, {
          waitUntil: 'domcontentloaded',
          timeout: navigationTimeout(input),
          signal,
        });
        break;
      case 'back':
        await page.goBack({
          waitUntil: 'domcontentloaded',
          timeout: navigationTimeout(input),
          signal,
        });
        break;
      case 'forward':
        await page.goForward({
          waitUntil: 'domcontentloaded',
          timeout: navigationTimeout(input),
          signal,
        });
        break;
      case 'reload':
        await page.reload({
          waitUntil: 'domcontentloaded',
          timeout: navigationTimeout(input),
          signal,
        });
        break;
      case 'close':
        await page.close();
        break;
      case 'viewport':
        await page.setViewportSize({ width: input.width, height: input.height });
        break;
      default:
        await interact(page, input as BrowserInteraction, signal, allowPassword);
    }
    this.options.changed?.();
  }

  async execute(
    value: unknown,
    operation: Pick<BrowserOptions, 'signal' | 'approve'> = this.options,
  ): Promise<string> {
    const input = browserRequest.parse(value) as BrowserPageRequest;
    const signal = AbortSignal.any([this.options.signal, operation.signal]);
    signal.throwIfAborted();
    this.assertCurrent();
    if (this.busy) throw new Error('Another owned-browser action is still pending.');
    this.busy = true;
    const abort = () => {
      if (this.options.signal.aborted) void this.dispose().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    let status: BrowserActionStatus | undefined;
    try {
      if (input.action === 'pages')
        return JSON.stringify({
          pages: [...this.pages].map(([pageId, page]) => ({ pageId, url: page.url() })),
          ownedOnly: true,
        });
      const page = input.action === 'open' ? undefined : this.page(input.pageId);
      let approved = true;
      if (!['read', 'console', 'screenshot', 'close'].includes(input.action)) {
        approved = await operation.approve(input, signal);
        if (!approved) throw new Error('Owned-browser action was not approved.');
      }
      signal.throwIfAborted();
      this.assertCurrent();
      const expiry = new AbortController();
      const actionSignal = AbortSignal.any([signal, expiry.signal]);
      const deadline = settleDeadline(input, (error) => {
        expiry.abort(error);
        void this.dispose().catch(() => {});
      });
      try {
        return await Promise.race([
          (async () => {
            const selector = 'selector' in input ? input.selector : undefined;
            status = {
              pageId: page && 'pageId' in input ? input.pageId : undefined,
              action: input.action,
              phase: 'start',
              selector,
              rect: page ? await selectorRect(page, selector) : undefined,
            };
            this.options.action?.(status);
            const result =
              input.action === 'open'
                ? await this.open(input.url, navigationTimeout(input), actionSignal)
                : JSON.stringify(await this.inspect(page!, input, actionSignal, approved));
            signal.throwIfAborted();
            this.assertCurrent();
            this.options.action?.({ ...status, phase: 'end' });
            return result;
          })(),
          deadline.promise,
        ]);
      } finally {
        deadline.cancel();
      }
    } catch (error) {
      if (status)
        this.options.action?.({
          ...status,
          phase: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      throw error;
    } finally {
      this.busy = false;
      signal.removeEventListener('abort', abort);
    }
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.closing ??= (async () => {
      await Promise.all([...this.frameStreams.values()].map((stop) => stop())).catch(() => {});
      this.frameStreams.clear();
      const browser = await this.launching?.catch(() => undefined);
      await browser?.close();
      this.pages.clear();
      this.messages.clear();
      this.titles.clear();
      this.options.changed?.();
    })();
    return this.closing;
  }
}

export class SessionBrowser {
  private current?: { owner: string; abort: AbortController; browser: OwnedBrowser };
  private closing?: Promise<void>;
  private busy = false;
  private revisionValue = 0;
  private readonly observers = new Set<() => void>();
  private readonly actionObservers = new Set<BrowserActionListener>();

  currentUrl(): string | undefined {
    return this.current?.browser.currentUrl();
  }
  onDidChange(listener: () => void): () => void {
    this.observers.add(listener);
    return () => {
      this.observers.delete(listener);
    };
  }
  onDidAction(listener: BrowserActionListener): () => void {
    this.actionObservers.add(listener);
    return () => {
      this.actionObservers.delete(listener);
    };
  }
  async startFrames(pageId: string, listener: BrowserFrameListener): Promise<() => Promise<void>> {
    const current = this.current;
    if (!current) return async () => {};
    return current.browser.startFrames(pageId, listener);
  }
  async interact(value: unknown): Promise<void> {
    const input = browserUserAction.parse(value);
    if (!this.current) throw new Error('No owned browser page is open.');
    if (input.revision !== this.revisionValue)
      throw new Error('The browser page changed; retry from the current frame.');
    await this.current.browser.interactUser(input);
  }
  async preview(value: unknown): Promise<BrowserPreview> {
    const input = browserUserAction.parse(value);
    if (!this.current) throw new Error('No owned browser page is open.');
    if (input.revision !== this.revisionValue)
      throw new Error('The browser page changed; retry from the current frame.');
    return this.current.browser.preview(input);
  }
  async selection(pageId: string): Promise<string> {
    if (!this.current) throw new Error('No owned browser page is open.');
    return this.current.browser.selection(pageId);
  }
  async accessibility(pageId: string): Promise<BrowserAccessibility> {
    if (!this.current) throw new Error('No owned browser page is open.');
    return this.current.browser.accessibility(pageId);
  }
  async mirror(): Promise<BrowserMirror | undefined> {
    const current = this.current;
    if (!current) return;
    const latest = await current.browser.mirror(this.revisionValue);
    return latest && current === this.current
      ? { ...latest, revision: this.revisionValue }
      : undefined;
  }
  async bind(owner: string): Promise<void> {
    await this.closing;
    if (this.current && this.current.owner !== owner) await this.revoke();
  }

  async execute(owner: string, value: unknown, options: BrowserOptions): Promise<string> {
    if (this.busy) throw new Error('Another owned-browser action is still pending.');
    this.busy = true;
    try {
      await this.bind(owner);
      options.signal.throwIfAborted();
      if (!this.current) {
        const abort = new AbortController();
        this.current = {
          owner,
          abort,
          browser: new OwnedBrowser({
            signal: abort.signal,
            executablePath: options.executablePath,
            headless: options.headless,
            approve: async () => false,
            changed: this.changed,
            action: (status) => {
              for (const listener of this.actionObservers) listener(status);
            },
          }),
        };
      }
      return await this.current.browser.execute(value, options);
    } finally {
      this.busy = false;
    }
  }

  private changed = () => {
    this.revisionValue += 1;
    for (const listener of this.observers) listener();
  };

  revoke(): Promise<void> {
    const current = this.current;
    this.current = undefined;
    current?.abort.abort();
    this.changed();
    const closing = Promise.all([this.closing, current?.browser.dispose()]).then(() => {});
    this.closing = closing;
    return closing.finally(() => {
      if (this.closing === closing) this.closing = undefined;
    });
  }
}
