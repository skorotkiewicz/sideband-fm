import { expect, spyOn, test } from 'bun:test';
import { fetchFeed, publicAddress } from '../../src/network/feed-fetch';
import { discoverFeed } from '../../src/reader/discovery';

const origin = 'http://localhost:3000';
function post(url: string, headers: Record<string, string> = {}) {
  const request = new Request(`${origin}/api/fetch-feed`, {
    method: 'POST',
    headers: { host: 'localhost:3000', origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ url }),
  });
  return fetchFeed(request, 3000);
}

test('only the local reader can POST JSON feed requests', async () => {
  const url = 'http://127.0.0.1:3002/rss.xml';
  const rejected: Record<string, string>[] = [
    { origin: 'null' },
    { origin: 'http://localhost:3001' },
    { host: 'example.com:3000', origin: 'http://example.com:3000' },
    { 'sec-fetch-site': 'cross-site' },
  ];
  for (const headers of rejected) expect((await post(url, headers)).status).toBe(403);
  expect((await post(url, { 'content-type': 'text/plain' })).status).toBe(415);
  const get = new Request(origin, { headers: { host: 'localhost:3000', origin } });
  expect((await fetchFeed(get, 3000)).status).toBe(405);
});

test('only global unicast addresses are eligible for public feed requests', async () => {
  for (const ip of ['104.26.0.240', '2606:4700:20::681a:1f0']) expect(publicAddress(ip)).toBe(true);
  for (const ip of [
    '0.0.0.0',
    '10.1.1.2',
    '127.0.0.2',
    '100.64.1.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.10.1',
    '192.0.2.1',
    '198.18.0.1',
    '240.0.0.1',
    '::',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '64:ff9b::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    'ff02::1',
    'invalid',
  ])
    expect(publicAddress(ip)).toBe(false);
  for (const url of [
    'file:///etc/hosts',
    'http://example.com/feed.xml',
    'https://example.com:8080/feed.xml',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://10.1.2.3/',
    'https://169.254.169.254/',
  ])
    expect((await post(url)).status).toBe(403);
  expect((await post('https://user:secret@example.com/rss.xml')).status).toBe(400);
});

test('local requests exclude the reader itself and non-feed paths', async () => {
  for (const host of ['localhost', '127.0.0.1']) {
    expect((await post(`http://${host}:3000/rss.xml`)).status).toBe(403);
    expect((await post(`http://${host}:0/rss.xml`)).status).toBe(403);
    expect((await post(`https://${host}/rss.xml`)).status).toBe(403);
  }
  for (const path of [
    '/.sideband/secret',
    '/admin',
    '/sideband/../secret',
    '/rss.xml?debug=1',
    '/sideband/other.json',
  ])
    expect((await post('http://localhost:3002' + path)).status).toBe(404);
});

test('discovery and XML fetch work without CORS and isolate upstream data from browser state', async () => {
  const paths: string[] = [];
  const credentials: string[] = [];
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      paths.push(path);
      for (const key of ['cookie', 'authorization', 'origin', 'referer'])
        if (req.headers.has(key)) credentials.push(key);
      if (path === '/public/sideband/feed.json')
        return Response.json({
          name: 'Local',
          pin: 'a'.repeat(64),
          head: 'head.json',
          events: 'events.json',
        });
      if (path === '/atom.xml')
        return new Response(
          '<feed xmlns="http://www.w3.org/2005/Atom"><title>Station</title><entry><id>1</id><title>Test</title></entry></feed>',
          {
            headers: { 'Set-Cookie': 'upstream=cookie', 'Content-Type': 'text/html' },
          },
        );
      if (path === '/rss.xml') return Response.redirect(new URL('/private', req.url), 302);
      if (path === '/feed.xml') return new Response('x'.repeat(2_000_001));
      return new Response('not found', { status: 404 });
    },
  });
  try {
    const base = upstream.url.href;
    const get = (url: URL) =>
      post(url.href, {
        cookie: 'browser=cookie',
        authorization: 'Bearer test',
      });
    expect(await discoverFeed(base, get)).toMatchObject({
      name: 'Local',
      url: base + 'public/sideband/feed.json',
    });
    expect(await discoverFeed(base + 'atom.xml', get)).toMatchObject({ format: 'Atom', name: 'Station' });
    const res = await get(new URL('atom.xml', base));
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.has('set-cookie')).toBe(false);
    expect((await get(new URL('rss.xml', base))).status).toBe(404);
    expect((await get(new URL('feed.xml', base))).status).toBe(413);
    expect(paths).not.toContain('/private');
    expect(paths).not.toContain('/');
    expect(credentials).toEqual([]);
  } finally {
    upstream.stop(true);
  }
});

test('random local ports work without configuration and redirects stay on the same origin and feed paths', async () => {
  let location = 'public/atom.xml';
  let hits = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      hits++;
      if (new URL(req.url).pathname === '/public/atom.xml')
        return new Response('ok', { headers: { 'X-Sideband-Final-URL': 'http://localhost:3000/admin' } });
      return new Response(null, { status: 307, headers: { location } });
    },
  });
  try {
    const base = `http://localhost:${server.port}`;
    const get = () => post(`${base}/rss.xml`);
    const result = await get();
    expect(result.status).toBe(200);
    expect(await result.text()).toBe('ok');
    expect(result.headers.get('x-sideband-final-url')).toBe(`${base}/public/atom.xml`);
    expect(hits).toBe(2);
    for (location of [
      'http://localhost:3000/rss.xml',
      'http://localhost:80/rss.xml',
      `${server.url.href}rss.xml`,
      'https://example.com/atom.xml',
    ]) {
      hits = 0;
      expect((await get()).status).toBe(403);
      expect(hits).toBe(1);
    }
    hits = 0;
    location = '/rss.xml';
    expect((await get()).status).toBe(422);
    expect(hits).toBe(6);
  } finally {
    server.stop(true);
  }
});

test('public redirects are checked at every hop before any connection to the new destination', async () => {
  const first = 'https://1.1.1.1/rss.xml';
  const second = 'https://8.8.8.8/path/atom.xml';
  const network = spyOn(globalThis, 'fetch');
  try {
    network.mockResolvedValueOnce(Response.redirect(second, 301)).mockResolvedValueOnce(new Response('ok'));
    const response = await post(first);
    expect(await response.text()).toBe('ok');
    expect(response.headers.get('x-sideband-final-url')).toBe(second);
    expect(network.mock.calls.map(([url]) => String(url))).toEqual([first, second]);
    for (const blocked of [
      'http://localhost:4321/rss.xml',
      'https://127.0.0.1/rss.xml',
      'https://10.0.0.1/',
      'https://[::1]/',
      'http://1.1.1.1/',
      'https://1.1.1.1:8080/',
    ]) {
      network.mockClear();
      network
        .mockResolvedValueOnce(Response.redirect(second, 302))
        .mockResolvedValueOnce(Response.redirect(blocked, 308));
      expect((await post(first)).status).toBe(403);
      expect(network).toHaveBeenCalledTimes(2);
    }
  } finally {
    network.mockRestore();
  }
});
