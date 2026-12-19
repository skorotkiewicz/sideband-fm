import { transport } from './transport.js';
import { readText } from '../network/read-text.js';
import { sync, type FeedEvent, type Head } from '../core/protocol.js';

export type Snapshot = { head: Head; log: FeedEvent[] };
export type Source = { url: string; name: string; pin: string };

export async function json(response: Response) {
  return JSON.parse(await readText(response, 2_000_000));
}

export function stationUrl(raw: string) {
  const url = URL.parse(raw.trim());
  if (
    !url ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  ) {
    throw new Error('Use an HTTPS blog or feed URL, or a local HTTP address.');
  }
  url.pathname = url.pathname.replace(/feed%2ejson$/i, 'feed.json');
  url.hash = '';
  return url;
}

export function isManifest(url: URL) {
  return url.pathname.endsWith('/feed.json') || url.pathname === '/.well-known/sideband.json';
}

export function feedUrl(raw: string) {
  const url = stationUrl(raw);
  if (!isManifest(url)) throw new Error('Not a Sideband manifest URL.');
  return url.href;
}

// Do not label an ordinary network failure or expired checkpoint as a rewrite.
export function integrityReason(error: unknown) {
  if (!(error instanceof Error)) return;
  if (
    [
      'Invalid signing grant',
      'Unauthorized signing key change',
      'Signing key outside its validity period',
    ].includes(error.message)
  )
    return 'The publishing key was not authorized for this history.';
  if (error.message.startsWith('Station key changed')) return 'The publisher key changed.';
  if (error.message === 'Rollback') return 'The station sent an older history.';
  if (error.message === 'Conflicting head' || error.message === 'Gap or conflicting history')
    return 'The station sent a conflicting history.';
  if (error.message === 'Untrusted key' || error.message === 'Untrusted key or invalid signature')
    return 'The signature did not verify.';
}

// A blocked destination or unreachable server will not improve by probing more paths.
export class FeedAccessError extends Error {}

export async function request(url: URL) {
  const response = await transport.fetchFeed(url);
  if (!response.ok) {
    const message = (await response.text()).slice(0, 120) || 'Station unavailable';
    if ([403, 502, 504].includes(response.status)) throw new FeedAccessError(message);
    throw new Error(message);
  }
  return response;
}

// The reader transports set finalUrl only after checking every redirect.
// Resolve relative resources there, but do not replace the subscription URL.
type Manifest = Source & { finalUrl?: string };
export async function readManifest(raw: string, get = request): Promise<Manifest> {
  const url = new URL(feedUrl(raw));
  const response = await get(url);
  const feed = await json(response);
  if (
    typeof feed?.pin !== 'string' ||
    !/^[0-9a-f]{64}$/.test(feed.pin) ||
    feed.head !== 'head.json' ||
    feed.events !== 'events.json'
  )
    throw new Error('Not a Sideband feed.');
  const name = typeof feed.name === 'string' && feed.name.trim() ? feed.name.trim().slice(0, 80) : url.host;
  return { url: url.href, pin: feed.pin, name, ...(response.finalUrl && { finalUrl: response.finalUrl }) };
}

// A preview already has the manifest. Subsequent syncs read the pinned URL directly,
// never rediscovering it or treating descriptive metadata as routing instructions.
export async function loadFeed(
  input: string | Manifest,
  known?: Source,
  saved?: Snapshot,
): Promise<{ source: Source; snapshot: Snapshot }> {
  const { finalUrl, ...manifest } = typeof input === 'string' ? await readManifest(input) : input;
  if (known && known.pin !== manifest.pin) throw new Error('Station key changed. Kept the pinned key.');
  const source = known ?? manifest;
  const url = finalUrl ?? feedUrl(source.url);
  const read = async (file: string) => json(await request(new URL(file, url)));
  const head = await read('head.json');
  const current = saved?.log ?? [];
  if (head?.seq > current.length + 2048) throw new Error('Sync limit exceeded');
  let events: unknown[] | undefined;
  const log = await sync(source.pin, current, head, async (i, n) => {
    if (!events) {
      const all = await read('events.json');
      if (!Array.isArray(all) || all.length < head.seq) throw new Error('Incomplete event log');
      events = all;
    }
    return events.slice(i, i + n);
  });
  const name = head.profile?.name ?? (head.grant ? new URL(url).host : source.name);
  return { source: { ...source, name }, snapshot: { head, log } };
}
