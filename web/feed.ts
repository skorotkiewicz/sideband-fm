import { sync, type FeedEvent, type Head } from '../index';

export type Snapshot = { head: Head; log: FeedEvent[] };
export type Source = { url: string; name: string; pin: string };

export async function readText(response: Response, limit: number) {
  if (!response.ok || !response.body) throw new Error('Station unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0,
    text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new Error('Response too large');
    }
    text += decoder.decode(value, { stream: true });
  }
}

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
  if (error.message.startsWith('Station key changed')) return 'The publisher key changed.';
  if (error.message === 'Rollback') return 'The station sent an older history.';
  if (error.message === 'Conflicting head' || error.message === 'Gap or conflicting history')
    return 'The station sent a conflicting history.';
  if (error.message === 'Untrusted key' || error.message === 'Untrusted key or invalid signature')
    return 'The signature did not verify.';
}

// Keep the preview bridge limited to the public files already served by server.ts.
export function request(url: URL) {
  const local =
    ['http://127.0.0.1:3001', 'http://localhost:3001'].includes(url.origin) &&
    /^\/(public\/)?sideband\/(feed|head|events)\.json$/.test(url.pathname) &&
    !url.search;
  return fetch(local ? `/local-blog${url.pathname}` : url.href, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
}

export async function readManifest(raw: string): Promise<Source> {
  const url = new URL(feedUrl(raw));
  const feed = await json(await request(url));
  if (
    typeof feed?.pin !== 'string' ||
    !/^[0-9a-f]{64}$/.test(feed.pin) ||
    feed.head !== 'head.json' ||
    feed.events !== 'events.json'
  )
    throw new Error('Not a Sideband feed.');
  const name = typeof feed.name === 'string' && feed.name.trim() ? feed.name.trim().slice(0, 80) : url.host;
  return { url: url.href, pin: feed.pin, name };
}

// A preview already has the manifest. Subsequent syncs read the pinned URL directly,
// never rediscovering it or treating descriptive metadata as routing instructions.
export async function loadFeed(
  input: string | Source,
  known?: Source,
  saved?: Snapshot,
): Promise<{ source: Source; snapshot: Snapshot }> {
  const manifest = typeof input === 'string' ? await readManifest(input) : input;
  if (known && known.pin !== manifest.pin) throw new Error('Station key changed. Kept the pinned key.');
  const source = known ?? manifest;
  const url = feedUrl(source.url);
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
  return { source, snapshot: { head, log } };
}
