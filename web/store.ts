import { replay, sync, type FeedEvent, type Head, type Story } from '../index';
import { stations } from '../stations';

export type Signal = Story & { station: number; id: string; time: number; versions: FeedEvent[] };
type Snapshot = { head: Head; log: FeedEvent[] };
const cache = new Map<number, Snapshot>();
export const pins: string[] = JSON.parse(localStorage.getItem('pins') ?? '[]');

export function signals() {
  const all: Signal[] = [];
  for (const [station, { log }] of cache) {
    for (const [seq, post] of replay(log).posts) {
      all.push({
        ...post.story,
        station,
        id: `${station}-${seq}`,
        time: post.versions[0]!.time,
        versions: post.versions,
      });
    }
  }
  return all.sort((a, b) => b.time - a.time);
}

// Verify disk data too. An expired checkpoint can be read offline, never used as a fresh head.
export async function restore() {
  for (const [station, pin] of pins.entries()) {
    const saved = localStorage.getItem(pin);
    if (!saved) continue;
    const { head, log } = JSON.parse(saved);
    const checked = await sync(pin, [], head, async (i, n) => log.slice(i, i + n), 0);
    cache.set(station, { head, log: checked });
  }
}

async function json(response: Response) {
  if (!response.ok || !response.body) throw new Error('Station unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0,
    text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    length += value.byteLength;
    if (length > 2_000_000) {
      await reader.cancel();
      throw new Error('Response too large');
    }
    text += decoder.decode(value, { stream: true });
  }
}

export async function refresh() {
  const next = await json(await fetch('/pins'));
  if (
    !Array.isArray(next) ||
    next.length !== stations.length ||
    !next.every((pin) => typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin))
  )
    throw new Error('Invalid station keys');
  if (!pins.length) {
    // Demo catalog is trusted on first use, then pinned across sessions.
    pins.push(...next);
    localStorage.setItem('pins', JSON.stringify(next));
  }
  if (next.some((pin, i) => pin !== pins[i])) throw new Error('Station key changed');
  let added = 0;
  for (const [i, pin] of pins.entries()) {
    const snapshot = cache.get(i);
    const current = snapshot?.log ?? [];
    const base = `/feed/${i}`;
    const conditional = snapshot && snapshot.head.expires > Date.now();
    const res = await fetch(`${base}/head`, {
      headers: conditional ? { 'If-None-Match': `"${snapshot.head.signature}"` } : {},
    });
    if (conditional && res.status === 304) continue;
    const head = await json(res);
    if (head.seq > current.length + 2048) throw new Error('Sync limit exceeded');
    const log = await sync(pin, current, head, async (after, limit) =>
      json(await fetch(`${base}/events?after=${after}&limit=${limit}`)),
    );
    localStorage.setItem(pin, JSON.stringify({ head, log }));
    cache.set(i, { head, log });
    added += log.length - current.length;
  }
  return added;
}
