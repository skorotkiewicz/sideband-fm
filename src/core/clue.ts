import { z } from 'zod';
import type { Story } from './protocol.js';

// A reader convention inside signed plain text, not an extension of the closed
// v1 event schema. Verify the untouched story before extracting its footer.
const marker = '\n\n[sideband:clue] ';
const label = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((s) => s.isWellFormed());
export const clueDetails = z.strictObject({
  frequency: z
    .string()
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  hint: label(120).optional(),
  encore: label(1000).optional(),
});
export type ClueDetails = z.infer<typeof clueDetails>;

export function clueBody(body: string, details: ClueDetails) {
  const data = clueDetails.parse(details);
  if (!body.trim()) throw new Error('A clue needs an article body.');
  const signed =
    Object.keys(data).length || body.includes(marker) ? body + marker + JSON.stringify(data) : body;
  if (signed.length > 12000) throw new Error('Article and clue exceed 12,000 characters.');
  return signed;
}

export function splitClue({ body, clue }: Pick<Story, 'body' | 'clue'>): {
  body: string;
  details?: ClueDetails;
} {
  if (!clue) return { body };
  const at = body.lastIndexOf(marker);
  if (at > 0) {
    try {
      const details = clueDetails.parse(JSON.parse(body.slice(at + marker.length)));
      return { body: body.slice(0, at), details };
    } catch {
      // A malformed or unknown footer is ordinary article text, not routing data.
    }
  }
  return { body, details: {} };
}
