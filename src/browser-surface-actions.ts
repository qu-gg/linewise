import type { BrowserUserAction } from './browser-live.js';
import type { BrowserViewMessage } from './browser-view-policy.js';

export type BrowserViewAction = Exclude<
  BrowserViewMessage,
  { type: 'ready' | 'addToChat' | 'frameAck' | 'copySelection' | 'paste' | 'accessibility' }
>;

export function userAction(
  request: BrowserViewAction,
  pageId: string,
  revision: number,
): BrowserUserAction {
  switch (request.type) {
    case 'back':
    case 'forward':
    case 'reload':
      return { action: request.type, pageId, revision };
    case 'viewport':
      return {
        action: 'viewport',
        pageId,
        revision,
        width: request.width,
        height: request.height,
      };
  }
  return interactionAction(request, pageId, revision);
}

function interactionAction(
  request: Exclude<BrowserViewAction, { type: 'back' | 'forward' | 'reload' | 'viewport' }>,
  pageId: string,
  revision: number,
): BrowserUserAction {
  switch (request.type) {
    case 'click':
      return { action: 'click', pageId, revision, x: request.x, y: request.y };
    case 'scroll':
      return {
        action: 'scroll',
        pageId,
        revision,
        x: request.x,
        y: request.y,
        deltaX: request.deltaX,
        deltaY: request.deltaY,
      };
    case 'key':
      return {
        action: 'key',
        pageId,
        revision,
        key: request.key,
        ctrlKey: request.ctrlKey,
        metaKey: request.metaKey,
        altKey: request.altKey,
        shiftKey: request.shiftKey,
      };
    case 'text':
      return { action: 'text', pageId, revision, text: request.text };
    case 'drag':
      return {
        action: 'drag',
        pageId,
        revision,
        x1: request.x1,
        y1: request.y1,
        x2: request.x2,
        y2: request.y2,
      };
    case 'find':
      return {
        action: 'find',
        pageId,
        revision,
        query: request.query,
        direction: request.direction,
      };
    case 'pick':
      return { action: 'pick', pageId, revision, x: request.x, y: request.y };
  }
}
