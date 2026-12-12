import type { Locator, Page } from 'playwright-core';
import type { BrowserRequest } from './browser-policy.js';
import {
  DEFAULT_BROWSER_INTERACTION_TIMEOUT_MS,
  DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS,
} from './browser-policy.js';

const DIAGNOSTIC_TIMEOUT_MS = 1_000;
const DIAGNOSTIC_MATCHES = 3;

export type BrowserInteraction = Extract<
  BrowserRequest,
  { action: 'click' | 'hover' | 'fill' | 'press' | 'select' }
>;

interface TargetState {
  tag: string;
  role: string | null;
  label: string | null;
  text: string | null;
  visible: boolean;
  enabled: boolean;
  box: { x: number; y: number; width: number; height: number } | null;
}

export function navigationTimeout(input: { timeoutMs?: number }): number {
  return input.timeoutMs ?? DEFAULT_BROWSER_NAVIGATION_TIMEOUT_MS;
}

async function readTarget(locator: Locator, index: number): Promise<TargetState> {
  const item = locator.nth(index);
  const options = { timeout: DIAGNOSTIC_TIMEOUT_MS };
  const [tag, role, label, text, visible, enabled, box] = await Promise.all([
    item.evaluate((element) => element.tagName.toLowerCase(), undefined, options),
    item.getAttribute('role', options),
    item.getAttribute('aria-label', options),
    item.textContent(options),
    item.isVisible(),
    item.isEnabled(),
    item.boundingBox(options),
  ]);
  return { tag, role, label, text, visible, enabled, box };
}

function describeTarget(state: TargetState): string {
  const name = (state.label ?? state.text ?? '').trim().slice(0, 80);
  const role = state.role ? ` role="${state.role}"` : '';
  const box = state.box
    ? `${Math.round(state.box.width)}x${Math.round(state.box.height)} at ${Math.round(state.box.x)},${Math.round(state.box.y)}`
    : 'no visible box';
  const status = state.visible ? 'visible' : 'hidden';
  const enabled = state.enabled ? 'enabled' : 'disabled';
  return `<${state.tag}${role}> ${JSON.stringify(name)} ${status}, ${enabled}, ${box}`;
}

async function targetState(locator: Locator, index: number): Promise<string | undefined> {
  try {
    return describeTarget(await readTarget(locator, index));
  } catch {
    return undefined;
  }
}

async function describeMatches(locator: Locator, count: number, limit: number): Promise<string> {
  const states = await Promise.all(
    Array.from({ length: Math.min(count, limit) }, (_, index) => targetState(locator, index)),
  );
  return states.filter((state): state is string => Boolean(state)).join('; ');
}

async function singleSelector(
  page: Page,
  input: BrowserInteraction,
  allowPassword: boolean,
): Promise<string> {
  const selector = input.selector;
  if (!selector) throw new Error('Unsupported browser interaction.');
  const locator = page.locator(selector);
  const count = await locator.count();
  if (count === 0)
    throw new Error(
      `Selector ${JSON.stringify(selector)} matched no elements; browser actions require exactly one.`,
    );
  if (count > 1) {
    const candidates = await describeMatches(locator, count, DIAGNOSTIC_MATCHES);
    throw new Error(
      `Selector ${JSON.stringify(selector)} matched ${count} elements; browser actions require exactly one.` +
        (candidates ? ` Candidates: ${candidates}.` : ''),
    );
  }
  if ((await locator.getAttribute('type', { timeout: DIAGNOSTIC_TIMEOUT_MS })) === 'password')
    if (!allowPassword) throw new Error('Password fields require explicit browser approval.');
  return selector;
}

async function applyInteraction(
  locator: Locator,
  input: BrowserInteraction,
  timeout: number,
  signal?: AbortSignal,
): Promise<void> {
  switch (input.action) {
    case 'click':
      await locator.click({ timeout, signal });
      return;
    case 'hover':
      await locator.hover({ timeout, signal });
      return;
    case 'fill':
      await locator.fill(input.text, { timeout, signal });
      return;
    case 'press':
      await locator.press(input.key, { timeout, signal });
      return;
    case 'select':
      await locator.selectOption(input.values, { timeout, signal });
  }
}

async function interactionError(
  input: BrowserInteraction,
  locator: Locator,
  timeout: number,
  error: unknown,
): Promise<Error> {
  const target = await targetState(locator, 0);
  const detail = error instanceof Error ? error.message : String(error);
  const timedOut = /timeout \d+ms exceeded/i.test(detail);
  return new Error(
    `Browser ${input.action} ${timedOut ? `timed out after ${timeout} ms` : 'failed'} for selector ` +
      `${JSON.stringify(input.selector)} (1 match${target ? `: ${target}` : ''}). ` +
      'The owned page is still open; retry with a different selector or a larger timeoutMs. ' +
      `Playwright reported: ${detail.slice(0, 2000)}`,
    { cause: error },
  );
}

export async function interact(
  page: Page,
  input: BrowserInteraction,
  signal?: AbortSignal,
  allowPassword = false,
): Promise<void> {
  if (input.action === 'press' && !input.selector) {
    await page.keyboard.press(input.key);
    return;
  }
  const locator = page.locator(await singleSelector(page, input, allowPassword));
  const timeout = input.timeoutMs ?? DEFAULT_BROWSER_INTERACTION_TIMEOUT_MS;
  try {
    await applyInteraction(locator, input, timeout, signal);
  } catch (error) {
    throw await interactionError(input, locator, timeout, error);
  }
}
