import { z } from 'zod';
import { imageInputSchema } from './image-policy.js';
import { questionAnswers } from './questions.js';
import { sessionTitle } from './state-schema.js';
import { OPENROUTER_ENDPOINT_SLUG } from './model-routes.js';
import { approvalGrants, permissionMode } from './terminal-policy.js';

export const webviewMessage = z.discriminatedUnion('type', [
  z
    .object({
      v: z.literal(1),
      type: z.literal('approval'),
      id: z.string().uuid(),
      decision: z.enum(['allow', 'skip']),
      grant: z.enum(approvalGrants).optional(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('approvalSettings'),
      id: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('permissions'),
      mode: permissionMode,
      confirmed: z.boolean().optional(),
    })
    .strict(),
  z.object({ v: z.literal(1), type: z.literal('permissionSettings') }).strict(),
  z.object({ v: z.literal(1), type: z.literal('dictationToggle') }).strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('pasteImages'),
      images: z.array(imageInputSchema).min(1).max(8),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum([
      'ready',
      'connect',
      'disconnect',
      'new',
      'sessions',
      'cancel',
      'attach',
      'attachContext',
      'output',
      'openFolder',
      'compact',
      'inspectContext',
      'terminals',
      'clearQueue',
      'resumeQueue',
      'keepAll',
      'discardAll',
      'showBrowser',
      'memories',
      'loadOlder',
    ]),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.literal('openImage'),
      id: z.string().min(1).max(200),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum(['prompt', 'queuePrompt']),
    text: z.string().trim().min(1).max(128_000),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.literal('editPrompt'),
      id: z.string().min(1).max(100),
      text: z.string().trim().min(1).max(128_000),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('forkTurn'),
      id: z.string().min(1).max(100),
      boundary: z.enum(['before', 'after']),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('retryTurn'),
      id: z.string().min(1).max(100),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.enum([
      'review',
      'keep',
      'discard',
      'copyTool',
      'inspectAttachment',
      'removeAttachment',
      'attachOffer',
      'dismissOffer',
      'removeQueued',
      'openSession',
      'resumeSession',
      'archiveSession',
      'restoreSession',
      'keepSession',
      'unkeepSession',
      'removeSession',
    ]),
    id: z.string().min(1).max(100),
    text: z.string().max(1_048_576).optional(),
    sessionId: z.string().min(1).max(200).optional(),
  }),
  z
    .object({
      v: z.literal(1),
      type: z.enum(['hunkReview', 'hunkKeep', 'hunkDiscard']),
      id: z.string().min(1).max(100),
      hunkId: z.string().min(1).max(100),
    })
    .strict(),
  z.object({
    v: z.literal(1),
    type: z.literal('config'),
    id: z.enum(['model', 'thinking', 'mode']),
    value: z.string().min(1).max(300),
  }),
  z.object({ v: z.literal(1), type: z.literal('contextLimit'), tokens: z.number().int() }).strict(),
  z.object({ v: z.literal(1), type: z.literal('modelCatalog') }).strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('perfFrame'),
      frameMs: z.number().finite().nonnegative(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('modelRoute'),
      value: z.union([z.literal('auto'), z.string().regex(OPENROUTER_ENDPOINT_SLUG)]),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('questionAnswer'),
      id: z.string().min(1).max(100),
      answers: questionAnswers,
    })
    .strict(),
  z
    .object({ v: z.literal(1), type: z.literal('questionCancel'), id: z.string().min(1).max(100) })
    .strict(),
  z
    .object({
      v: z.literal(1),
      type: z.literal('renameSession'),
      id: z.string().min(1).max(100),
      title: sessionTitle,
    })
    .strict(),
  z.object({ v: z.literal(1), type: z.literal('refreshSessions') }).strict(),
  z.object({ v: z.literal(1), type: z.literal('focus'), focused: z.boolean() }).strict(),
  z.object({ v: z.literal(1), type: z.literal('link'), href: z.string().max(4096) }),
]);
