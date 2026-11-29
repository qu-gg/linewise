import type { OmpClient } from './acp.js';
import type { HostView } from './host-view.js';
import type { Operation } from './host-operations.js';
import type { AppliedRoute, RoutePresentation } from './model-route.js';
import type { PermissionMode } from './terminal-policy.js';
import {
  configPresentation,
  connectionPresentation,
  sessionPresentation,
} from './session-presentation.js';

export interface SnapshotState {
  client: OmpClient | undefined;
  operation: { kind: Operation } | undefined;
  permissionMode: PermissionMode | undefined;
  compacting: boolean;
  commands: readonly string[];
  browserUrl: string;
  host: string;
  workspace: string;
  error: string;
  activeRoute: AppliedRoute | undefined;
  modelRoute: RoutePresentation;
}

export function hostSnapshot(view: HostView, state: SnapshotState) {
  const operation = state.operation;
  const connecting = operation?.kind === 'connect' || operation?.kind === 'select';
  return {
    ...connectionPresentation(state.client, view.active()),
    permissions: state.permissionMode ?? 'rules',
    busy: Boolean(operation && !connecting),
    connecting,
    compacting: state.compacting,
    cancellable: operation?.kind === 'prompt',
    historyChanging: operation?.kind === 'history',
    ...sessionPresentation(view.active()),
    ...view.sessionPresentation(),
    contextLimit: view.limits.presentation(),
    canCompact: state.commands.includes('compact'),
    canInspectContext: state.commands.includes('context'),
    browserUrl: state.browserUrl,
    host: state.host,
    workspace: state.workspace,
    error: state.error,
    ...view.chat.presentation(),
    ...view.contextPresentation(),
    grants: view.grantsPresentation(),
    ...view.followUps.snapshot(view.owner()),
    configs: configPresentation(state.client, state.activeRoute),
    modelRoute: state.modelRoute,
    changes: view.changes(),
  };
}
