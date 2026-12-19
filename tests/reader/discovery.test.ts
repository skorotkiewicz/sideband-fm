import { expect, test } from 'bun:test';
import { alternateUrl, blogUrl, discoverFeed } from '../../src/reader/discovery';
import { loadFeed } from '../../src/reader/feed';

test('accepts domains, blog URLs and local addresses without relaxing transport rules', () => {
  expect(blogUrl(' Example.com/posts/#latest ').href).toBe('https://example.com/posts/');
  expect(blogUrl('127.0.0.1:3001').href).toBe('http://127.0.0.1:3001/');
  expect(blogUrl('localhost:3001/blog/').href).toBe('http://localhost:3001/blog/');
  for (const input of ['http://example.org/', 'https://me:secret@example.org', 'file:///tmp/', '/posts', ''])
    expect(() => blogUrl(input)).toThrow();
});

test('resolves relative links without following foreign hosts, ports, credentials or other files', () => {
  const page = blogUrl('example.com/blog/');
  const base = new URL('/posts/', page);
  expect(alternateUrl(page, base, 'news/feed%2Ejson#item')).toBe('https://example.com/posts/news/feed.json');
  expect(alternateUrl(page, page, '/sideband/feed.json')).toBe('https://example.com/sideband/feed.json');
  for (const href of [
    '//elsewhere.org/feed.json',
    'https://example.com:8443/feed.json',
    'https://me@example.com/feed.json',
    'javascript:void(0)',
    '/events.json',
  ])
    expect(alternateUrl(page, base, href)).toBeUndefined();
  expect(alternateUrl(page, blogUrl('elsewhere.org'), 'feed.json')).toBeUndefined();
});

const manifest = { name: 'Blog', pin: 'a'.repeat(64), head: 'head.json', events: 'events.json' };
const paths = ['/sideband/feed.json', '/.well-known/sideband.json', '/public/sideband/feed.json'];

function site(path: string) {
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      const { pathname } = new URL(req.url);
      requests.push(pathname);
      if (pathname === path) return Response.json(manifest);
      if (pathname === '/sideband/feed.json') return Response.json({ ...manifest, head: '/unexpected' });
      return new Response('Not found', { status: 404 });
    },
  });
  return { server, requests };
}

for (const [i, path] of paths.entries()) {
  test(`discovers ${path} without a readable homepage and stops after a valid manifest`, async () => {
    const { server, requests } = site(path);
    try {
      const source = await discoverFeed(server.url.href, fetch);
      expect(source.url).toBe(new URL(path, server.url).href);
      expect(requests).toEqual(['/', ...paths.slice(0, i + 1)]);
      if ('format' in source) throw new Error('Expected Sideband');
      await expect(loadFeed(source, { ...source, pin: 'b'.repeat(64) })).rejects.toThrow(
        'Station key changed',
      );
      expect(requests.length).toBe(i + 2);
    } finally {
      server.stop(true);
    }
  });
}

test('direct links bypass discovery, including when missing', async () => {
  const { server, requests } = site('/custom/feed.json');
  try {
    const source = await discoverFeed(new URL('/custom/feed%2Ejson', server.url).href, fetch);
    expect(source).toMatchObject({ pin: manifest.pin });
    await expect(discoverFeed(new URL('/missing/feed.json', server.url).href, fetch)).rejects.toThrow(
      'unavailable',
    );
    expect(requests).toEqual(['/custom/feed.json', '/missing/feed.json']);
    await expect(discoverFeed(server.url.href, fetch)).rejects.toThrow('No Sideband feed found');
  } finally {
    server.stop(true);
  }
});

test('redirected HTML and XML resolve relative links against the checked destination', async () => {
  const requests: string[] = [];
  const result = await discoverFeed('https://old.example/', async (url) => {
    requests.push(url.href);
    if (url.host === 'old.example')
      return Object.assign(
        new Response('<link rel="alternate" type="application/vnd.sideband+json" href="news/feed.json">'),
        { finalUrl: 'https://blog.example/new/' },
      );
    return Response.json(manifest);
  });
  expect(requests).toEqual(['https://old.example/', 'https://blog.example/new/news/feed.json']);
  expect(result.url).toBe(requests[1]!);
  const rss = await discoverFeed('https://old.example/rss.xml', async () =>
    Object.assign(
      new Response(
        '<rss><channel><title>News</title><item><title>Item</title><link>first</link></item></channel></rss>',
      ),
      { finalUrl: 'https://blog.example/new/feed.xml' },
    ),
  );
  expect(rss.url).toBe('https://old.example/rss.xml');
  if (!('entries' in rss)) throw Error('Expected RSS');
  expect(rss.entries[0]!.link).toBe('https://blog.example/new/first');
});
