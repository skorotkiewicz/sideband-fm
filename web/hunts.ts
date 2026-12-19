import { stations as demos } from '../src/demo/stations';
import { splitClue } from '../src/core/clue';
import type { Signal } from './store';

export type Hunt = {
  id: string;
  slots: Map<string, { signal: Signal; found: boolean }>;
  count: number;
};

export function huntId(s: Signal) {
  if (!s.clue || s.unsigned || !s.versions.length) return;
  if (s.station < demos.length) return 'demo';
  return s.details?.frequency ? `shared:${s.details.frequency}` : `solo:${s.station}`;
}

// A reader who opened an ordinary post before a clue was added hasn't found
// it yet. Preserve discoveries across unrelated edits, but not changed hunts.
function discovered(s: Signal, readSeq: number | undefined) {
  if (readSeq === s.versions.at(-1)!.seq) return true;
  const previous = s.versions.find((v) => v.seq === readSeq)?.payload;
  if (!previous || !('story' in previous) || !previous.story.clue) return false;
  return splitClue(previous.story).details?.frequency === s.details?.frequency;
}

export function frequencies(
  items: Signal[],
  history: string[],
  revisions: Record<string, number>,
  showDemos = true,
) {
  const hunts = new Map<string, Hunt>();
  if (showDemos) hunts.set('demo', { id: 'demo', slots: new Map(), count: 0 });
  const opened = new Set(history);
  for (const signal of items) {
    const id = huntId(signal);
    if (!id || (!showDemos && id === 'demo')) continue;
    const hunt = hunts.get(id) ?? { id, slots: new Map(), count: 0 };
    hunts.set(id, hunt);
    // Shared stations contribute at most one slot per permanent publisher
    // root, even after key rotation, reposts or a move to a new URL.
    const slot = id.startsWith('solo:') ? signal.id : signal.versions[0]!.feed;
    const prior = hunt.slots.get(slot);
    if (prior?.found) continue;
    const found = opened.has(signal.id) && discovered(signal, revisions[signal.id]);
    if (!prior || found) hunt.slots.set(slot, { signal, found });
    if (found && hunt.count < 3) hunt.count++;
  }
  return hunts;
}
