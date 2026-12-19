import type { Snapshot } from './feed.js';

// The desktop entry point replaces only the I/O, before the reader starts.
export const transport: {
  fetchFeed: (url: URL) => Promise<Response>;
  demos?: Snapshot[];
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
} = {
  fetchFeed(url) {
    return fetch('/api/fetch-feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href }),
      credentials: 'omit',
      redirect: 'error',
      mode: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
  },
};
