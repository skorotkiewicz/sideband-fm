import { expect, test } from 'bun:test';
import { fetchFeed, previewPorts, publicAddress } from './feed-fetch';
import { discoverFeed } from './web/discovery';

const origin = 'http://localhost:3000';
function post(url: string, ports = previewPorts(), headers: Record<string, string> = {}) {
  const request = new Request(`${origin}/api/fetch-feed`, {
    method: 'POST',
    headers: { host: 'localhost:3000', origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ url }),
  });
  return fetchFeed(request, 3000, ports);
}

test('only the local reader can POST JSON feed requests', async () => {
  const url = 'http://127.0.0.1:3002/rss.xml';
  const rejected: Record<string, string>[] = [
    { origin: 'null' },
    { origin: 'http://localhost:3001' },
    { host: 'example.com:3000', origin: 'http://example.com:3000' },
    { 'sec-fetch-site': 'cross-site' },
  ];
  for (const headers of rejected) expect((await post(url, previewPorts(), headers)).status).toBe(403);
  expect((await post(url, previewPorts(), { 'content-type': 'text/plain' })).status).toBe(415);
  const get = new Request(origin, { headers: { host: 'localhost:3000', origin } });
  expect((await fetchFeed(get, 3000, previewPorts())).status).toBe(405);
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

test('preview ports are explicit, reject the reader port and expose only public paths', async () => {
  expect([...previewPorts()]).toEqual([3001, 3002]);
  expect([...previewPorts(' 4321,8080 ')]).toEqual([4321, 8080]);
  expect([...previewPorts('')]).toEqual([]);
  for (const value of ['80', '1234oops', '65536']) expect(() => previewPorts(value)).toThrow();
  expect((await post('http://127.0.0.1:3000/rss.xml', previewPorts('3000'))).status).toBe(403);
  expect((await post('http://localhost:3003/rss.xml')).status).toBe(403);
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
      post(url.href, previewPorts(String(upstream.port)), {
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
    expect((await get(new URL('rss.xml', base))).status).toBe(422);
    expect((await get(new URL('feed.xml', base))).status).toBe(413);
    expect(paths).not.toContain('/private');
    expect(paths).not.toContain('/');
    expect(credentials).toEqual([]);
  } finally {
    upstream.stop(true);
  }
});
