import type { OmpClient } from './acp.js';
import type { HostView } from './host-view.js';
import type { Operation } from './host-operations.js';
import type { AppliedRoute, RoutePresentation } from './model-route.js';
import type { PermissionMode } from './terminal-policy.js';
import type { SavedSession } from './state.js';
import type { FollowUps } from './follow-ups.js';
import type { SessionGrants } from './session-grants.js';
import type { ContextLimitView } from './context-limit-view.js';
import type { MemoryPresentation } from './memory-status.js';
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
  session: SavedSession | undefined;
  owner: string;
  followUps: FollowUps;
  grants: SessionGrants;
  limits: ContextLimitView;
  memory: MemoryPresentation | undefined;
}

export function hostSnapshot(view: HostView, state: SnapshotState) {
  const operation = state.operation;
  const connecting = operation?.kind === 'connect' || operation?.kind === 'select';
  return {
    ...connectionPresentation(state.client, state.session),
    permissions: state.permissionMode ?? 'rules',
    busy: Boolean(operation && !connecting),
    connecting,
    compacting: state.compacting,
    cancellable: operation?.kind === 'prompt',
    historyChanging: operation?.kind === 'history',
    ...sessionPresentation(state.session),
    ...view.sessionPresentation(),
    contextLimit: state.limits.presentation(),
    compactionThresholdTokens: state.limits.threshold.value,
    compactionThresholdPercent: state.limits.policy.value.thresholdPercent,
    compactionKeepRecentTokens: state.limits.policy.value.keepRecentTokens,
    compactionReserveTokens: state.limits.policy.value.reserveTokens,
    canCompact: state.commands.includes('compact'),
    speech: view.speechPresentation(),
    canInspectContext: state.commands.includes('context'),
    browserUrl: state.browserUrl,
    host: state.host,
    workspace: state.workspace,
    error: state.error,
    ...view.chat.presentation(),
    ...view.contextPresentation(),
    grants: state.grants.presentation(),
    ...state.followUps.snapshot(state.owner),
    configs: configPresentation(state.client, state.activeRoute),
    modelRoute: state.modelRoute,
    changes: view.changes(),
    diagnostics: view.chat.diagnosticsEnabled(),
    memory: state.memory,
  };
}
