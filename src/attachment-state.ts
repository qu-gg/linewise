import { z } from 'zod';
import { imageSchema } from './image-policy.js';
import { MAX_IMAGE_BYTES } from './attachment-policy.js';

const artifactId = /^[a-f0-9]{64}\.(?:txt|png|jpg|webp)$/;
export const attachmentArtifact = z
  .object({
    id: z.string().regex(artifactId),
    kind: z.enum(['text', 'image']),
    mimeType: z.string().max(100),
    bytes: z.number().int().positive().max(MAX_IMAGE_BYTES),
  })
  .strict();

const attachmentBody = {
  id: z.string().optional(),
  kind: z.enum(['selection', 'file', 'resource', 'diagnostics', 'image', 'browser']).optional(),
  label: z.string(),
  uri: z.string(),
  text: z.string().max(128_000),
  image: imageSchema.optional(),
  artifact: attachmentArtifact.optional(),
};

function consistentImage(value: {
  kind?: z.infer<typeof attachmentBody.kind>;
  image?: z.infer<typeof attachmentBody.image>;
  artifact?: z.infer<typeof attachmentArtifact>;
}): boolean {
  const hasImage = Boolean(value.image) || value.artifact?.kind === 'image';
  return (value.kind === 'image') === hasImage && !(value.artifact?.kind === 'text' && value.image);
}

export const attachment = z
  .object(attachmentBody)
  .refine(consistentImage, 'Image attachment kind and payload must agree.');

export type Attachment = z.infer<typeof attachment>;
export type AttachmentArtifact = z.infer<typeof attachmentArtifact>;
