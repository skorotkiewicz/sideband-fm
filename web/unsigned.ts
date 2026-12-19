import { z } from 'zod';
import type { Entry } from '../src/core/syndication';

// A revision here is just a local unread marker, not a signed event or proof.
export type CachedEntry = Entry & { revision: number };
export const cachedEntries = z
  .array(
    z.object({
      id: z.string().regex(/^[a-f0-9]{64}$/),
      revision: z.int().positive(),
      time: z.int(),
      title: z.string().max(200),
      body: z.string().min(1).max(12000),
      summary: z.string().max(400),
      author: z.string().max(160),
      link: z.string().max(2048).optional(),
    }),
  )
  .max(500);

// Keep older entries when they fall off a rolling feed. Reordering alone does
// not change read state, entry IDs or bookmarks.
export function mergeEntries(entries: Entry[], previous: CachedEntry[] = [], now = Date.now()) {
  const old = new Map(previous.map((e) => [e.id, e]));
  let changes = 0;
  const merged = entries.map((entry) => {
    const prior = old.get(entry.id);
    old.delete(entry.id);
    const time = entry.time || prior?.time || now;
    if (
      prior &&
      prior.title === entry.title &&
      prior.body === entry.body &&
      prior.summary === entry.summary &&
      prior.link === entry.link &&
      prior.author === entry.author &&
      prior.time === time
    )
      return prior;
    changes++;
    return { ...entry, time, revision: (prior?.revision ?? 0) + 1 };
  });
  return { entries: merged.concat([...old.values()]).slice(0, 500), changes };
}
