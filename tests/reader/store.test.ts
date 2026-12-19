import { expect, test } from 'bun:test';
import { transport } from '../../src/reader/transport';
import { stations as demos } from '../../src/demo/stations';
import { createIdentity, publish, signHead } from '../../src/core/protocol';

test('removing a station forgets only its cache, pin and article IDs, without shifting later stations', async () => {
  const key = createIdentity();
  const post = publish(key, undefined, {
    type: 'post',
    story: { title: 'Post', summary: 'Test', body: 'Hello', topic: 'Tech', minutes: 1, art: 0, clue: false },
  });
  const signed = { name: 'Signed', url: 'https://a.example/feed.json', pin: key.pin };
  const rss = { name: 'RSS', url: 'https://b.example/rss.xml', format: 'RSS' } as const;
  const atom = { name: 'Atom', url: 'https://c.example/atom.xml', format: 'Atom' } as const;
  const data = new Map([
    ['subscriptions', JSON.stringify([signed, rss, atom])],
    [key.pin, JSON.stringify({ head: signHead(key, post), log: [post] })],
    [`xml:${rss.url}`, '[]'],
    [`xml:${atom.url}`, '[]'],
  ]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (id: string) => data.get(id) ?? null,
      setItem: (id: string, value: string) => data.set(id, value),
      removeItem: (id: string) => data.delete(id),
    },
  });
  try {
    const store = await import('../../web/store');
    await store.restore();
    const first = demos.length;
    const middle = first + 1;
    const last = first + 2;
    const keep = ['0-1', `${last}-item`, `${middle}0-other`];
    const ids = [...keep, `${first}-1`, `${middle}-item`];
    const library = {
      following: [0, first, last], // The middle station was already unfollowed.
      saved: ids,
      history: ids,
      readRevisions: Object.fromEntries(ids.map((id) => [id, 1])),
    };
    expect(() => store.removeStation(0, library)).toThrow('Only added');
    const next = store.removeStation(middle, library);
    expect(next.saved).toEqual([...keep, `${first}-1`]);
    expect(data.has(`xml:${rss.url}`)).toBe(false);
    expect(store.stationSource(last)).toEqual(atom);
    expect(store.pinnedStation(key.pin)).toBe(first);
    expect(store.signals()).toHaveLength(1);
    store.integrityWarnings.set(first, 'Test warning');
    const cleaned = store.removeStation(first, next);
    expect(cleaned.following).toEqual([0, last]);
    expect(cleaned.saved).toEqual(keep);
    expect(cleaned.history).toEqual(keep);
    expect(Object.keys(cleaned.readRevisions)).toEqual(keep);
    for (const [k, value] of Object.entries(cleaned)) expect(data.get(k)).toBe(JSON.stringify(value));
    expect(data.get('subscriptions')).toBe(JSON.stringify([null, null, atom]));
    expect(data.has(key.pin)).toBe(false);
    expect(data.has(`xml:${atom.url}`)).toBe(true);
    expect(store.pinnedStation(key.pin)).toBe(-1);
    expect(store.integrityWarnings.has(first)).toBe(false);
    expect(store.signals()).toEqual([]);
    expect(() => store.removeStation(first, cleaned)).toThrow('Only added');

    const original = { ...transport };
    try {
      transport.showDemos = false;
      const local = 'http://localhost:4321/sideband/feed.json';
      const calls: string[] = [];
      const head = signHead(key, post);
      transport.fetchFeed = async (url) => {
        calls.push(url.href);
        if (url.href === local) return Response.json({ ...signed, head: 'head.json', events: 'events.json' });
        if (url.pathname.endsWith('/head.json')) return Response.json(head);
        return Response.json([post]);
      };
      const station = (await store.preview(local)).subscribe();
      expect(store.stationSource(station)?.url).toBe(local);
      calls.length = 0;
      await store.refresh([station]);
      expect(calls).toEqual([local, new URL('head.json', local).href]);
      store.removeStation(station, { ...cleaned, following: [station] });
      calls.length = 0;
      await store.refresh([station]);
      expect(calls).toEqual([]);
      expect(data.has(key.pin)).toBe(false);
    } finally {
      Object.assign(transport, original);
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
