import { replay, sync, type FeedEvent, type Story } from '../index';
import { stations as demos } from '../stations';
import { coverFor } from './rewind';
import { discoverFeed } from './discovery';
import { integrityReason, json, loadFeed, type Snapshot, type Source } from './feed';

export type Signal = Story & {
  cover?: string;
  station: number;
  id: string;
  time: number;
  versions: FeedEvent[];
};
const cache = new Map<number, Snapshot>();
const pins: string[] = JSON.parse(localStorage.getItem('pins') ?? '[]');

// Keep stable numeric IDs for follows, history and bookmarks, even after an unfollow.
const sources: Source[] = JSON.parse(localStorage.getItem('subscriptions') ?? '[]');
export const stations = [...demos, ...sources.map((s) => s.name)];
export function pinnedStation(pin: string) {
  const index = sources.findIndex((s) => s.pin === pin);
  return index < 0 ? pins.indexOf(pin) : demos.length + index;
}

function commit(i: number, snapshot: Snapshot) {
  localStorage.setItem(snapshot.head.feed, JSON.stringify(snapshot));
  cache.set(i, snapshot);
}

export async function preview(raw: string) {
  const manifest = await discoverFeed(raw);
  const known = sources.find((s) => s.url === manifest.url);
  const saved = known ? cache.get(pinnedStation(known.pin)) : undefined;
  const { source, snapshot } = await loadFeed(manifest, known, saved);
  const count = replay(snapshot.log).posts.size;
  return {
    source,
    count,
    subscribe() {
      if (snapshot.head.expires <= Date.now()) throw new Error('Expired head');
      const existing = pinnedStation(source.pin);
      if (existing >= 0) {
        if (known && cache.get(existing) === saved) commit(existing, snapshot);
        return existing;
      }
      const i = stations.length;
      commit(i, snapshot);
      localStorage.setItem('subscriptions', JSON.stringify([...sources, source]));
      sources.push(source);
      stations.push(source.name);
      return i;
    },
  };
}

export function signals() {
  const all: Signal[] = [];
  for (const [station, { log }] of cache) {
    for (const [seq, post] of replay(log).posts) {
      all.push({
        ...post.story,
        cover: coverFor(post.story, station),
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
  for (const [station] of stations.entries()) {
    const pin = station < demos.length ? pins[station] : sources[station - demos.length]?.pin;
    if (!pin) continue;
    const saved = localStorage.getItem(pin);
    if (!saved) continue;
    const { head, log } = JSON.parse(saved);
    const checked = await sync(pin, [], head, async (i, n) => log.slice(i, i + n), 0);
    cache.set(station, { head, log: checked });
  }
}

// Keep a warning visible until this particular station verifies successfully.
export const integrityWarnings = new Map<number, string>();
export async function refresh(following: number[]) {
  const jobs = [refreshDemos()];
  for (const [offset, source] of sources.entries()) {
    const station = demos.length + offset;
    if (!following.includes(station)) continue;
    const current = cache.get(station);
    jobs.push(
      loadFeed(source.url, source, current)
        .catch((error: unknown) => {
          const reason = integrityReason(error);
          if (reason) integrityWarnings.set(station, reason);
          throw error;
        })
        .then(({ snapshot }) => {
          if (cache.get(station) !== current) return 0;
          commit(station, snapshot);
          integrityWarnings.delete(station);
          return snapshot.log.length - (current?.log.length ?? 0);
        }),
    );
  }
  const results = await Promise.allSettled(jobs);
  const failure = results.find((r) => r.status === 'rejected');
  if (failure) throw failure.reason;
  return results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value : 0), 0);
}

async function refreshDemos() {
  const next = await json(await fetch('/pins'));
  if (
    !Array.isArray(next) ||
    next.length !== demos.length ||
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
    commit(i, { head, log });
    added += log.length - current.length;
  }
  return added;
}
