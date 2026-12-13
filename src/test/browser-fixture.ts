import type { TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import { chromium } from 'playwright-core';
import type { Browser } from 'playwright-core';
import { installNativeBrowser } from '../native-browser.js';
import type { NativeEditApi } from '../native-edit.js';

export function nativeBrowserTool() {
  let tool!: Parameters<NativeEditApi['registerTool']>[0];
  installNativeBrowser({
    registerTool: (definition) => {
      tool = definition;
    },
  });
  return tool;
}

function browserDocument(context: TestContext) {
  const dom = new JSDOM(
    '<body><h1>Untrusted fixture</h1><script>NEVER_SCRIPT_TEXT</script><button id="exact">Choose</button><input id="password" type="password" value="NEVER_PASSWORD_VALUE"><select><option>One</option></select></body>',
  );
  const descriptors = new Map(
    ['document', 'NodeFilter', 'CSS'].map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
  );
  Object.assign(globalThis, {
    document: dom.window.document,
    NodeFilter: dom.window.NodeFilter,
    CSS: { escape: (text: string) => text },
  });
  context.after(() => {
    dom.window.close();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  return dom;
}

type FakeState = { image: Buffer; actions: string[]; failFind?: boolean; hangClick?: boolean };

function fakeLocator(state: FakeState, selector: string) {
  const blocked = selector === '#blocked';
  const item = (index: number) => ({
    evaluate: async () => 'button',
    getAttribute: async (name: string) => (name === 'role' ? 'button' : null),
    textContent: async () => `${selector} candidate ${index}`,
    isVisible: async () => !blocked,
    isEnabled: async () => true,
    boundingBox: async () => (blocked ? null : { x: 1, y: 2, width: 30, height: 40 }),
  });
  return {
    count: async () => (selector === '.ambiguous' ? 2 : 1),
    getAttribute: async (name: string) =>
      name === 'type' && selector === '#password' ? 'password' : '',
    boundingBox: async () => ({ x: 1, y: 2, width: 30, height: 40 }),
    nth: item,
    click: async (options?: { timeout?: number }) => {
      if (blocked)
        throw new Error(
          `locator.click: Timeout ${options?.timeout}ms exceeded.\nwaiting for element to be visible, enabled and stable`,
        );
      if (state.hangClick) await new Promise(() => {});
      state.actions.push(`click:${options?.timeout ?? 'default'}`);
    },
    hover: async () => {
      state.actions.push('hover');
    },
    fill: async (value?: string) => {
      state.actions.push(`fill:${value ?? ''}`);
    },
    press: async () => {
      state.actions.push('press');
    },
    selectOption: async () => {
      state.actions.push('select');
    },
  };
}

function fakePage(state: FakeState) {
  let url = 'about:blank';
  let closed = false;
  const listeners = new Map<string, (...args: never[]) => void>();
  const cdpListeners = new Map<string, (event: unknown) => void>();
  const cdp = {
    send: async (method: string, params?: { query?: string; direction?: string }) => {
      if (method === 'Page.startScreencast') state.actions.push('screencast-start');
      if (method === 'Page.stopScreencast') state.actions.push('screencast-stop');
      if (method === 'FindInPage.findFirst') state.actions.push(`find:${params?.query ?? ''}`);
      if (method === 'FindInPage.findNext') state.actions.push('find:next');
      if (method === 'FindInPage.findPrev') state.actions.push('find:prev');
      if (method === 'FindInPage.stop') state.actions.push('find:stop');
      if (state.failFind && method.startsWith('FindInPage.')) throw new Error('Find unavailable');
      if (method === 'Accessibility.getFullAXTree')
        return {
          nodes: [
            { role: { value: 'button' }, name: { value: 'Save' } },
            { ignored: true, role: { value: 'ignored' } },
          ],
        };
    },
    on: (event: string, handler: (event: unknown) => void) => cdpListeners.set(event, handler),
    detach: async () => {},
    emit: (event: string, value: unknown) => cdpListeners.get(event)?.(value),
  };
  const current = {
    viewportSize: () => ({ width: 1100, height: 800 }),
    url: () => url,
    title: async () => 'Fixture',
    isClosed: () => closed,
    on: (event: string, handler: (...args: never[]) => void) => listeners.set(event, handler),
    close: async () => {
      closed = true;
      listeners.get('close')?.();
    },
    goto: async (target: string) => {
      if (target.endsWith('/fail')) throw new Error('Navigation failure');
      url = target;
    },
    evaluate: async (callback: (argument?: unknown) => unknown, argument?: unknown) => {
      const pageWindow = {
        getSelection: () => ({ toString: () => 'fixture selection', removeAllRanges: () => {} }),
        find: () => {
          state.actions.push('find-fallback');
          return true;
        },
      };
      Object.defineProperty(globalThis, 'window', {
        value: pageWindow,
        configurable: true,
      });
      try {
        return callback(argument);
      } finally {
        Reflect.deleteProperty(globalThis, 'window');
      }
    },
    screenshot: async () => state.image,
    goBack: async () => {
      state.actions.push('back');
    },
    goForward: async () => {
      state.actions.push('forward');
    },
    reload: async () => {
      state.actions.push('reload');
    },
    setViewportSize: async () => {
      state.actions.push('viewport');
    },
    locator: (selector: string) => fakeLocator(state, selector),
    context: () => ({ newCDPSession: async () => cdp }),
    mouse: {
      click: async (x: number, y: number) => state.actions.push(`click:${x},${y}`),
      move: async (x: number, y: number) => state.actions.push(`move:${x},${y}`),
      wheel: async (x: number, y: number) => state.actions.push(`wheel:${x},${y}`),
      down: async () => state.actions.push('down'),
      up: async () => state.actions.push('up'),
    },
    keyboard: {
      type: async (text: string) => state.actions.push(`type:${text}`),
      insertText: async (text: string) => state.actions.push(`insert:${text}`),
      press: async (key: string) => state.actions.push(`press:${key}`),
    },
    cdp,
    emit: (event: string, value: unknown) => listeners.get(event)?.(value as never),
  };
  return current;
}

export function engine(context: TestContext) {
  const dom = browserDocument(context);
  const state = {
    closed: false,
    closeError: undefined as Error | undefined,
    image: Buffer.from('unit image'),
    actions: [] as string[],
    routes: [] as Array<(route: unknown) => Promise<void>>,
    pages: [] as ReturnType<typeof fakePage>[],
    failFind: false as boolean | undefined,
    hangClick: false as boolean | undefined,
  };
  const fakeContext = () => {
    const pages: ReturnType<typeof fakePage>[] = [];
    return {
      pages,
      setDefaultTimeout: () => {},
      setDefaultNavigationTimeout: () => {},
      route: async (_pattern: string, callback: (route: unknown) => Promise<void>) => {
        state.routes.push(callback);
      },
      newPage: async () => {
        const current = fakePage(state);
        pages.push(current);
        state.pages.push(current);
        return current;
      },
    };
  };
  context.mock.method(chromium, 'launch', async () => {
    let context: ReturnType<typeof fakeContext> | undefined;
    return {
      newContext: async () => (context ??= fakeContext()),
      close: async () => {
        if (state.closeError) {
          const error = state.closeError;
          state.closeError = undefined;
          throw error;
        }
        state.closed = true;
        for (const current of context?.pages ?? []) await current.close();
      },
    } as unknown as Browser;
  });
  return { dom, state };
}
