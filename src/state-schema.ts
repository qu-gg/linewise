import { z } from 'zod';
import { childEntry } from './child-registry.js';
import { historySnapshotSchema } from './history.js';
import { imageSchema } from './image-policy.js';
import { attachment, attachmentArtifact } from './attachment-state.js';
import { streamMetrics } from './stream-metrics.js';
import { usageSchema } from './usage-schema.js';

export const transcriptName = /^[a-f0-9]{32}\.json$/;
const block = z.object({
  id: z.string(),
  kind: z.enum(['text', 'thought', 'tool', 'plan', 'note', 'image', 'compaction']),
  text: z.string(),
  title: z.string().optional(),
  status: z.string().optional(),
  input: z.string().optional(),
  toolKind: z.string().optional(),
  toolName: z.string().max(100).optional(),
  command: z.string().optional(),
  receivedAt: z.number().finite().nonnegative().optional(),
  model: z.string().optional(),
  image: imageSchema.optional(),
  note: z.string().max(300).optional(),
  intent: z.string().max(200).optional(),
  location: z
    .object({ path: z.string().min(1).max(4096), line: z.number().int().positive().optional() })
    .optional(),
  entries: z
    .array(
      z.object({
        content: z.string().max(2048),
        status: z.enum(['pending', 'in_progress', 'completed']),
      }),
    )
    .max(100)
    .optional(),
});
export const turn = z.object({
  id: z.string(),
  prompt: z.string(),
  status: z.enum(['running', 'completed', 'cancelled', 'failed']),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  revision: z.number().int().nonnegative().optional(),
  blocks: z.array(block),
  children: z.array(childEntry).max(8).optional(),
  attachment: attachment.optional(),
  attachments: z.array(attachment).max(8).optional(),
  history: z
    .object({
      sessionId: z.string(),
      promptEntryId: z.string(),
      afterEntryId: z.string().nullable(),
    })
    .optional(),
  stream: streamMetrics.optional(),
});
export const sessionTitle = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => !/[\p{Cc}\p{Cf}]/u.test(value));
const session = z.object({
  id: z.string(),
  root: z.string(),
  label: z.string(),
  title: sessionTitle.optional(),
  archivedAt: z.number().finite().nonnegative().optional(),
  pinnedAt: z.number().finite().nonnegative().optional(),
  turns: z.array(turn),
  turnCount: z.number().int().nonnegative().optional(),
  lastActivityAt: z.number().finite().nonnegative().optional(),
  transcript: z
    .object({
      file: z.string().regex(transcriptName),
      turns: z.number().int().nonnegative(),
      bytes: z.number().int().nonnegative(),
    })
    .strict()
    .optional(),
  usage: usageSchema.optional(),
  sessionFile: z
    .string()
    .regex(/^[\w.-]+\.jsonl$/)
    .optional(),
  handoff: z
    .object({
      fromSessionId: z.string().min(1).max(128),
      fromLabel: z.string().max(200),
      at: z.number().finite().nonnegative(),
      summaryBytes: z.number().int().nonnegative(),
    })
    .strict()
    .optional(),
  historyTransition: z
    .object({
      before: historySnapshotSchema,
      entryId: z.string(),
      keepTurns: z.number().int().nonnegative(),
      archiveId: z.string(),
    })
    .optional(),
});
const hunkIdentity = z.object({ id: z.string(), signature: z.string() });
const change = z.object({
  id: z.string(),
  sessionId: z.string(),
  path: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  applied: z.string().nullable().optional(),
  suggestion: z.string().nullable().optional(),
  state: z.enum(['applying', 'pending', 'conflict']),
  updatedAt: z.number(),
  revision: z.number().int().nonnegative().optional(),
  destination: z.object({ path: z.string(), before: z.null(), after: z.string() }).optional(),
  intermediate: z.string().nullable().optional(),
  resolving: z.boolean().optional(),
  incomplete: z.boolean().optional(),
  hunkIds: z.array(hunkIdentity).optional(),
  hunkIntent: z
    .object({ before: z.string(), after: z.string(), hunkIds: z.array(hunkIdentity) })
    .optional(),
  operations: z
    .array(
      z.object({
        kind: z.enum(['create', 'edit', 'delete', 'rename']),
        at: z.number(),
        added: z.number().int().nonnegative().optional(),
        removed: z.number().int().nonnegative().optional(),
        turnId: z.string().optional(),
        toolCallId: z.string().optional(),
        tool: z.enum(['write', 'edit', 'rename', 'code_action', 'notebook_edit']).optional(),
      }),
    )
    .max(256)
    .optional(),
});
const state = z.object({
  version: z.literal(1),
  sessions: z.array(session),
  changes: z.array(change),
  activeSessionId: z.string().optional(),
  lastModel: z.string().max(300).optional(),
  archivePolicyStartedAt: z.number().finite().nonnegative().optional(),
});
const storedTextArtifact = attachmentArtifact.refine(
  (artifact) => artifact.kind === 'text',
  'State text payload must reference a text artifact.',
);
const storedTextRef = z.object({ chunks: z.array(storedTextArtifact).min(1).max(1024) }).strict();
const storedText = z.union([z.string(), storedTextRef]);
const storedNullableText = storedText.nullable();
const storedImageArtifact = attachmentArtifact.refine(
  (artifact) => artifact.kind === 'image',
  'State image payload must reference an image artifact.',
);
const storedImageRef = z
  .object({
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
    artifact: storedImageArtifact,
  })
  .strict();
const storedImage = z.union([imageSchema, storedImageRef]);
const storedBlock = block.extend({ image: storedImage.optional() });
const storedTurn = turn.extend({ blocks: z.array(storedBlock) });
const storedSession = session.extend({ turns: z.array(storedTurn) });
const storedChange = change.extend({
  before: storedNullableText,
  after: storedNullableText,
  applied: storedNullableText.optional(),
  suggestion: storedNullableText.optional(),
  destination: z.object({ path: z.string(), before: z.null(), after: storedText }).optional(),
  intermediate: storedNullableText.optional(),
  hunkIntent: z
    .object({ before: storedText, after: storedText, hunkIds: z.array(hunkIdentity) })
    .optional(),
});
export const storedState = state.extend({
  sessions: z.array(storedSession),
  changes: z.array(storedChange),
});
export type StoredTextRef = z.infer<typeof storedTextRef>;
export type StoredState = z.infer<typeof storedState>;
export type StoredBlock = z.infer<typeof storedBlock>;
export type StoredChange = z.infer<typeof storedChange>;
export type StoredSession = z.infer<typeof storedSession>;
export type StoredTurn = z.infer<typeof storedTurn>;
export type StoredImagePayload = NonNullable<StoredBlock['image']>;
export type StateData = z.infer<typeof state>;
export type ChatBlock = z.infer<typeof block>;
export type Turn = z.infer<typeof turn>;
export type SavedSession = z.infer<typeof session>;
