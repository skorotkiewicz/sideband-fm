import { feeds } from './demo';
import { hash, MAX_BATCH, signHead } from './index';

const result = await Bun.build({ entrypoints: ['./web/app.ts'], minify: true, target: 'browser' });
if (!result.success) throw new AggregateError(result.logs);
const assets = new Map<string, Blob>([
  ['/icon.svg', Bun.file('web/favicon.svg')],
  ['/', Bun.file('web/index.html')],
  ['/app.js', result.outputs[0]!],
  ['/app.css', Bun.file('web/app.css')],
  ['/tape.svg', Bun.file('web/tape.svg')],
  ['/dm.woff2', Bun.file('node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2')],
]);
for (let i = 0; i < 12; i++) assets.set(`/art/${i}.webp`, Bun.file(`web/art/${i}.webp`));
const heads = feeds.map(({ key, log }) => signHead(key, log.at(-1)!));
const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  async fetch(req, server) {
    const url = new URL(req.url);
    const asset = assets.get(url.pathname);
    if (asset)
      return new Response(asset, {
        headers: {
          'Content-Security-Policy':
            "default-src 'self'; img-src 'self' data:; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
          'X-Content-Type-Options': 'nosniff',
        },
      });
    // Local preview for static servers without CORS. Never forward a user-supplied
    // host, arbitrary path, credentials or redirects to a server-side fetch.
    const preview =
      /^\/local-blog\/((?:public\/)?(?:sideband\/(?:feed|head|events)\.json|(?:rss|atom|feed)\.xml))$/.exec(
        url.pathname,
      );
    if (preview) {
      const client = server.requestIP(req)?.address;
      if (
        req.method !== 'GET' ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(client ?? '') ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ) {
        return new Response('Local preview only', { status: 403 });
      }
      try {
        const upstream = await fetch(`http://127.0.0.1:3001/${preview[1]}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!upstream.ok) throw new Error('Local feed unavailable');
        return new Response(upstream.body, {
          headers: {
            'Content-Type': preview[1]!.endsWith('.xml') ? 'text/plain; charset=utf-8' : 'application/json',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
      } catch {
        return new Response('Local feed unavailable', { status: 502 });
      }
    }
    if (url.pathname === '/pins') return Response.json(feeds.map((f) => f.key.pin));
    const route = /^\/feed\/(\d+)\/(head|events)$/.exec(url.pathname);
    const id = Number(route?.[1]);
    const feed = feeds[id];
    if (!feed) return new Response('Not found', { status: 404 });
    const { log, key } = feed;
    if (route![2] === 'head') {
      if (heads[id]!.expires < Date.now() + 60_000 || heads[id]!.hash !== hash(log.at(-1)!))
        heads[id] = signHead(key, log.at(-1)!);
      const head = heads[id]!;
      const headers = { ETag: `"${head.signature}"`, 'Cache-Control': 'no-cache' };
      if (req.headers.get('If-None-Match') === headers.ETag)
        return new Response(null, { status: 304, headers });
      return Response.json(head, { headers });
    }
    const after = Number(url.searchParams.get('after'));
    const limit = Number(url.searchParams.get('limit'));
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > MAX_BATCH
    )
      return new Response('Invalid range', { status: 400 });
    return Response.json(log.slice(after, after + limit));
  },
});
console.log(`Sideband: ${server.url}`);
