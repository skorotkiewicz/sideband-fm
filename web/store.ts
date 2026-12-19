import { transport } from './transport';
import { splitClue, type ClueDetails } from '../clue';
import { replay, sync, type FeedEvent, type Story } from '../index';
import { stations as demos } from '../stations';
import { coverFor } from './rewind';
import { discoverFeed, readXml, type XmlSource, type XmlFeed } from './discovery';
import { articleLink, entryStory } from '../syndication';
import { cachedEntries, mergeEntries, type CachedEntry } from './unsigned';
import { integrityReason, json, loadFeed, PreviewPaused, type Snapshot, type Source } from './feed';

export type Signal = Story & {
  cover?: string;
  details?: ClueDetails;
  station: number;
  id: string;
  time: number;
  versions: FeedEvent[];
  unsigned?: { format: XmlSource['format']; link?: string; author: string; revision: number };
};
const storage = transport.storage ?? localStorage;
const unsigned = new Map<number, CachedEntry[]>();
const cache = new Map<number, Snapshot>();
const pins: string[] = transport.showDemos ? JSON.parse(storage.getItem('pins') ?? '[]') : [];

// Article IDs start with the station index. Leave empty slots on removal;
// never renumber other stations or reuse a forgotten station's ID.
const sources: (Source | XmlSource | null)[] = JSON.parse(storage.getItem('subscriptions') ?? '[]');
// Desktop no longer ships demo stations. Reserve the original IDs so old
// bookmarks, clue progress and publisher histories keep the same owners.
export const stations = [
  ...demos.map((name) => (transport.showDemos ? name : undefined)),
  ...sources.map((s) => s?.name),
];
export function stationSource(station: number) {
  return sources[station - demos.length];
}

export function pinnedStation(pin: string) {
  const index = sources.findIndex((s) => s && 'pin' in s && s.pin === pin);
  return index < 0 ? pins.indexOf(pin) : demos.length + index;
}

export function stationIdentity(station: number) {
  return cache.get(station);
}

function remember(i: number, snapshot: Snapshot) {
  cache.set(i, snapshot);
  if (i < stations.length && snapshot.head.profile) stations[i] = snapshot.head.profile.name;
}

function commit(i: number, snapshot: Snapshot) {
  storage.setItem(snapshot.head.feed, JSON.stringify(snapshot));
  remember(i, snapshot);
}

function register(source: Source | XmlSource) {
  storage.setItem('subscriptions', JSON.stringify([...sources, source]));
  sources.push(source);
  return stations.push(source.name) - 1;
}

type Library = {
  following: number[];
  saved: string[];
  history: string[];
  readRevisions: Record<string, number>;
};

export function removeStation(station: number, library: Library): Library {
  const source = stationSource(station);
  if (!source) throw new Error('Only added stations can be removed.');
  const keep = (id: string) => !id.startsWith(`${station}-`);
  const next = {
    following: library.following.filter((i) => i !== station),
    saved: library.saved.filter(keep),
    history: library.history.filter(keep),
    readRevisions: Object.fromEntries(Object.entries(library.readRevisions).filter(([id]) => keep(id))),
  };
  const offset = station - demos.length;
  storage.setItem('subscriptions', JSON.stringify(sources.with(offset, null)));
  storage.removeItem('pin' in source ? source.pin : `xml:${source.url}`);
  for (const [key, value] of Object.entries(next)) storage.setItem(key, JSON.stringify(value));
  sources[offset] = null;
  stations[station] = undefined;
  cache.delete(station);
  unsigned.delete(station);
  integrityWarnings.delete(station);
  return next;
}

function commitXml(station: number, feed: XmlFeed) {
  const { entries, changes } = mergeEntries(feed.entries, unsigned.get(station));
  storage.setItem(`xml:${feed.url}`, JSON.stringify(entries));
  unsigned.set(station, entries);
  return changes;
}

export async function preview(raw: string) {
  const manifest = await discoverFeed(raw);
  const offset = sources.findIndex((s) => s?.url === manifest.url);
  const known = sources[offset] ?? undefined;
  if ('format' in manifest) {
    if (known && (!('format' in known) || known.format !== manifest.format))
      throw new Error('Station format changed.');
    const { entries, ...source } = manifest;
    const i = offset < 0 ? stations.length : demos.length + offset;
    const saved = unsigned.get(i);
    return {
      source,
      count: entries.length,
      subscribe() {
        if (unsigned.get(i) === saved) commitXml(i, manifest);
        return known ? i : register(source);
      },
    };
  }
  if (known && 'format' in known) throw new Error('Station format changed.');
  const saved = known ? cache.get(pinnedStation(known.pin)) : undefined;
  const { source, snapshot } = await loadFeed(manifest, known, saved);
  const count = replay(snapshot.log).posts.size;
  return {
    source,
    head: snapshot.head,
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
      return register(source);
    },
  };
}

export function signals() {
  const all: Signal[] = [];
  for (const [station, { log }] of cache) {
    for (const [seq, post] of replay(log).posts) {
      all.push({
        ...post.story,
        ...splitClue(post.story),
        cover: coverFor(post.story, station),
        station,
        id: `${station}-${seq}`,
        time: post.versions[0]!.time,
        versions: post.versions,
      });
    }
  }
  for (const [station, entries] of unsigned) {
    const source = stationSource(station);
    if (!source || !('format' in source)) continue;
    for (const entry of entries)
      all.push({
        ...entryStory(entry),
        station,
        versions: [],
        id: `${station}-${entry.id}`,
        time: entry.time,
        unsigned: {
          format: source.format,
          link: articleLink(entry.link),
          author: entry.author,
          revision: entry.revision,
        },
      });
  }
  return all.sort((a, b) => b.time - a.time);
}

// Verify disk data too. An expired checkpoint can be read offline, never used as a fresh head.
export async function restore() {
  for (const [station] of stations.entries()) {
    const source = stationSource(station);
    if (source && 'format' in source) {
      const saved = storage.getItem(`xml:${source.url}`);
      if (saved) unsigned.set(station, cachedEntries.parse(JSON.parse(saved)));
      continue;
    }
    const pin = station < demos.length ? pins[station] : source?.pin;
    if (!pin) continue;
    const saved: Snapshot | null = JSON.parse(storage.getItem(pin) ?? 'null');
    if (!saved) continue;
    const { head, log } = saved;
    const checked = await sync(pin, [], head, async (i, n) => log.slice(i, i + n), 0);
    if (stationSource(station) === source) remember(station, { head, log: checked });
  }
}

// Keep a warning visible until this particular station verifies successfully.
export const integrityWarnings = new Map<number, string>();
export async function refresh(following: number[]) {
  const jobs = transport.showDemos ? [refreshDemos()] : [];
  for (const [offset, source] of sources.entries()) {
    const station = demos.length + offset;
    if (!source || !following.includes(station)) continue;
    jobs.push(refreshStation(station, source));
  }
  const results = await Promise.allSettled(jobs);
  const failures = results.filter((r) => r.status === 'rejected');
  // Paused local previews must never mask a real failure on another station.
  if (failures.length)
    throw (failures.find((r) => !(r.reason instanceof PreviewPaused)) ?? failures[0]!).reason;
  return results.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value : 0), 0);
}

async function refreshStation(station: number, source: Source | XmlSource) {
  // Removing a station while a request is in flight must discard both its
  // response and any errors, even if it had no cached articles yet.
  try {
    if ('format' in source) {
      const saved = unsigned.get(station);
      const feed = await readXml(source.url);
      if (stationSource(station) !== source || unsigned.get(station) !== saved) return 0;
      if (feed.format !== source.format) throw new Error('Station format changed.');
      return commitXml(station, feed);
    }
    const current = cache.get(station);
    const { snapshot } = await loadFeed(source.url, source, current);
    if (stationSource(station) !== source || cache.get(station) !== current) return 0;
    commit(station, snapshot);
    integrityWarnings.delete(station);
    return snapshot.log.length - (current?.log.length ?? 0);
  } catch (error) {
    if (stationSource(station) !== source) return 0;
    const reason = integrityReason(error);
    if (reason && 'pin' in source) integrityWarnings.set(station, reason);
    throw error;
  }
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
    storage.setItem('pins', JSON.stringify(next));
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
