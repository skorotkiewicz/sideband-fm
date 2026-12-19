// The desktop entry point replaces only the I/O, before the reader starts.
export const transport: {
  fetchFeed: (url: URL) => Promise<Response & { finalUrl?: string }>;
  showDemos: boolean;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
} = {
  showDemos: true,
  async fetchFeed(url) {
    const response = await fetch('/api/fetch-feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: url.href }),
      credentials: 'omit',
      redirect: 'error',
      mode: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    const finalUrl = response.headers.get('X-Sideband-Final-URL') ?? undefined;
    return Object.assign(response, { finalUrl });
  },
};
