import { expect, test } from 'bun:test';
import { articleLink, parseSyndication } from '../../src/core/syndication';
import { mergeEntries } from '../../web/unsigned';
import { discoverFeed } from '../../src/reader/discovery';

const rss = `<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
<title>Radio &amp; Books</title>
<item><title>Hello</title><guid isPermaLink="false">stable</guid><link>/original</link>
<pubDate>Sat, 18 Jul 2026 10:00:00 GMT</pubDate><dc:creator>Author</dc:creator>
<description>First &amp; last</description><content:encoded><![CDATA[<p>A &amp; B</p><script>hidden</script><img src="https://tracker.example"><p>Hi <b>there</b>!</p>]]></content:encoded></item>
<item><guid>stable</guid><description>Duplicate</description></item>
<item><title>Two</title><link>javascript:alert(1)</link></item>
</channel></rss>`;
const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://feed.example/posts/">
<title>Signal</title><author><name>Test Author</name></author>
<entry><id>urn:abc</id><title>One</title><link rel="self" href="/self"/><link href="article"/>
<updated>2026-07-16T12:00:00Z</updated><summary>Read more</summary><content type="html">&lt;p&gt;An entry!&lt;/p&gt;</content></entry>
<entry><id>urn:def</id><title>Two</title><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Plain <b>text</b></p></div></content></entry>
</feed>`;

test('RSS keeps attribution and GUIDs, drops duplicate items, strips HTML, and resolves article links', () => {
  const parsed = parseSyndication(rss, 'https://blog.example/rss.xml');
  expect(parsed.name).toBe('Radio & Books');
  expect(parsed.entries.length).toBe(2);
  expect(parsed.entries[0]).toMatchObject({
    title: 'Hello',
    link: 'https://blog.example/original',
    summary: 'First & last',
    author: 'Author',
    time: Date.parse('2026-07-18T10:00:00Z'),
    body: 'A & B\n\nHi there!',
  });
  expect(parsed.entries[1]?.link).toBeUndefined();
  expect(articleLink('https://secret@blog.example/')).toBeUndefined();
  expect(articleLink('data:text/html,test')).toBeUndefined();
});

test('Atom selects alternate links, xml:base, authors, HTML and XHTML bodies', () => {
  const parsed = parseSyndication(atom);
  expect(parsed.format).toBe('Atom');
  expect(parsed.entries[0]).toMatchObject({
    title: 'One',
    body: 'An entry!',
    summary: 'Read more',
    author: 'Test Author',
    link: 'https://feed.example/posts/article',
    time: Date.parse('2026-07-16T12:00:00Z'),
  });
  expect(parsed.entries[1]?.body).toBe('Plain text');
});

test('XML rejects DTDs, damaged feeds, non-feed documents and oversized inputs', () => {
  for (const input of [
    '<!DOCTYPE rss><rss><channel/></rss>',
    '<html/>',
    '<rss><channel></rss>',
    '<feed>&bogus;</feed>',
    '<feed>'.repeat(50) + '</feed>'.repeat(50),
    '<feed>' + 'x'.repeat(2_000_000) + '</feed>',
  ])
    expect(() => parseSyndication(input)).toThrow();
});

test('stable keys preserve bookmarks across reorder, edits and rolling feed windows', () => {
  const original = mergeEntries(parseSyndication(rss).entries, [], 1000);
  const again = mergeEntries(parseSyndication(rss).entries.reverse(), original.entries, 2000);
  expect(again.changes).toBe(0);
  const changed = mergeEntries(
    parseSyndication(rss.replace('Hello', 'Edited')).entries.slice(0, 1),
    again.entries,
    3000,
  );
  expect(changed.changes).toBe(1);
  expect(changed.entries[0]).toMatchObject({ id: original.entries[0]!.id, title: 'Edited', revision: 2 });
  expect(changed.entries[1]).toEqual(original.entries[1]!);
});

test('discovers RSS and Atom, prefers Sideband and never silently falls back from an advertised signed feed', async () => {
  const hits: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      hits.push(path);
      if (path === '/custom') return new Response(atom);
      if (path === '/rss.xml') return new Response(rss);
      if (path === '/native/feed.json')
        return Response.json({ pin: 'a'.repeat(64), head: 'head.json', events: 'events.json' });
      if (['/', '/native', '/broken'].includes(path))
        return new Response(
          `<link rel="alternate" type="application/rss+xml" href="https://elsewhere.example/rss.xml"><link rel="alternate" type="application/atom+xml" href="/custom">${path === '/' ? '' : `<link rel="alternate" type="application/vnd.sideband+json" href="${path}/feed.json">`}`,
        );
      return new Response('', { status: 404 });
    },
  });
  try {
    const read = (path: string) => discoverFeed(new URL(path, server.url).href, fetch);
    expect(await read('/rss.xml')).toMatchObject({ format: 'RSS' });
    expect(await read('/custom')).toMatchObject({ format: 'Atom' });
    expect(hits).toEqual(['/rss.xml', '/custom']);
    expect(await read('/')).toMatchObject({ format: 'Atom' });
    hits.length = 0;
    expect(await read('/native')).toMatchObject({ pin: 'a'.repeat(64) });
    expect(hits).toEqual(['/native', '/native/feed.json']);
    await expect(read('/broken')).rejects.toThrow('advertised Sideband');
    expect(hits).not.toContain('/custom');
    expect(hits).not.toContain('/rss.xml');
    expect(await read('/empty')).toMatchObject({ format: 'RSS' });
  } finally {
    server.stop(true);
  }
});
