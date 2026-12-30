import type { SidebarRequest } from './host-view.js';
import type { PermissionMode } from './terminal-policy.js';

export interface RequestHandlers {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  newSession(): Promise<void>;
  switchSession(): Promise<void>;
  cancel(sessionId?: string): Promise<void>;
  postModelCatalog(): void;
  selectModelRoute(value: string): Promise<void>;
  prompt(sessionId: string | undefined, text: string): Promise<void>;
  editPrompt(id: string, text: string): Promise<void>;
  forkTurn(id: string, boundary: 'before' | 'after'): Promise<void>;
  retryTurn(id: string): Promise<void>;
  permissions(mode: PermissionMode, confirmed: boolean): Promise<void>;
  permissionSettings(): Promise<void>;
  terminals(): Promise<void> | undefined;
  config(id: 'model' | 'thinking' | 'mode', value: string): Promise<void>;
  contextLimit(tokens: number): Promise<void>;
  showBrowser(): Promise<void>;
  memories(): Promise<void> | undefined;
  sessionCommand(command: 'compact' | 'context'): Promise<void>;
}

export function routeRequest(request: SidebarRequest, handlers: RequestHandlers): Promise<void> {
  switch (request.type) {
    case 'connect':
      return handlers.connect();
    case 'disconnect':
      return handlers.disconnect();
    case 'new':
      return handlers.newSession();
    case 'sessions':
      return handlers.switchSession();
    case 'cancel':
      return handlers.cancel(request.sessionId);
    case 'modelCatalog':
      handlers.postModelCatalog();
      return Promise.resolve();
    case 'showBrowser':
      return handlers.showBrowser();
    case 'memories':
      return handlers.memories() ?? Promise.resolve();
    case 'modelRoute':
      return handlers.selectModelRoute(request.value);
    default:
      return conversationRequest(request, handlers);
  }
}

async function conversationRequest(
  request: SidebarRequest,
  handlers: RequestHandlers,
): Promise<void> {
  switch (request.type) {
    case 'prompt':
      await handlers.prompt(request.sessionId, request.text);
      break;
    case 'editPrompt':
      await handlers.editPrompt(request.id, request.text);
      break;
    case 'forkTurn':
      await handlers.forkTurn(request.id, request.boundary);
      break;
    case 'retryTurn':
      await handlers.retryTurn(request.id);
      break;
    case 'permissions':
      await handlers.permissions(request.mode, request.confirmed ?? false);
      break;
    case 'permissionSettings':
      await handlers.permissionSettings();
      break;
    default:
      await sessionRequest(request, handlers);
  }
}

async function sessionRequest(request: SidebarRequest, handlers: RequestHandlers): Promise<void> {
  switch (request.type) {
    case 'terminals':
      await handlers.terminals();
      break;
    case 'config':
      await handlers.config(request.id, request.value);
      break;
    case 'contextLimit':
      await handlers.contextLimit(request.tokens);
      break;
    case 'compact':
      await handlers.sessionCommand('compact');
      break;
    case 'inspectContext':
      await handlers.sessionCommand('context');
      break;
  }
}
