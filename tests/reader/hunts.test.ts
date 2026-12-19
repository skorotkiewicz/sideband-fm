import { expect, test } from 'bun:test';
import { authorizeSigner, createIdentity, publish, useSigner, type FeedEvent, type Story } from '../../src/core/protocol';
import { clueBody, splitClue } from '../../src/core/clue';
import { stations } from '../../src/demo/stations';
import { compare } from '../../web/rewind';
import type { Signal } from '../../web/store';
import { frequencies } from '../../web/hunts';

const solo: Story = { title: 'Hi', summary: 'Hi', body: 'Hi', topic: 'Tech', minutes: 1, art: 0, clue: true };
const shared = { ...solo, body: clueBody('Hi', { frequency: 'midnight-radio', encore: 'Surprise!' }) };
const station = stations.length;
function signal(index: number, ...versions: FeedEvent[]): Signal {
  const latest = versions.at(-1)!;
  if (!('story' in latest.payload)) throw new Error('Expected story');
  const story = latest.payload.story;
  return {
    ...story,
    ...splitClue(story),
    versions,
    station: index,
    id: `${index}-${versions[0]!.seq}`,
    time: latest.time,
  };
}
function opened(items: Signal[]) {
  return frequencies(
    items,
    items.map((s) => s.id),
    Object.fromEntries(items.map((s) => [s.id, s.versions.at(-1)!.seq])),
  );
}

test('shared frequencies count distinct publisher roots, not clicks, posts or rotated signing keys', () => {
  const key = createIdentity();
  const one = publish(key, undefined, { type: 'post', story: shared });
  const newKey = createIdentity();
  const signer = useSigner(newKey.secret, authorizeSigner(key, newKey.pin, one));
  const rotate = publish(signer, one, { type: 'rotate' });
  const two = publish(signer, rotate, { type: 'post', story: shared });
  const first = signal(station, one);
  const items = [first, first, signal(station, two)];
  const id = 'shared:midnight-radio';
  expect(opened(items).get(id)?.count).toBe(1);
  for (let i = 1; i <= 3; i++)
    items.push(signal(station + i, publish(createIdentity(), undefined, { type: 'post', story: shared })));
  expect(opened(items).get(id)?.count).toBe(3);
  expect(opened(items).get('demo')?.count).toBe(0);
  expect(frequencies(items, [], {}).get(id)?.count).toBe(0);
  expect(opened([{ ...first, unsigned: { format: 'RSS', author: '', revision: 1 } }]).has(id)).toBe(false);
});

test('three solo posts unlock only that station, independently of demo and shared progress', () => {
  const key = createIdentity();
  const one = publish(key, undefined, { type: 'post', story: solo });
  const two = publish(key, one, { type: 'post', story: solo });
  const three = publish(key, two, { type: 'post', story: solo });
  const items = [one, two, three].map((v) => signal(station, v));
  const other = signal(station + 1, publish(createIdentity(), undefined, { type: 'post', story: solo }));
  const hunts = opened([...items, other, signal(0, one)]);
  expect(hunts.get(`solo:${station}`)?.count).toBe(3);
  expect(hunts.get(`solo:${station + 1}`)?.count).toBe(1);
  expect(hunts.get('demo')?.count).toBe(1);
  expect(opened(items.slice(1)).get(`solo:${station}`)?.count).toBe(2);
});

test('a previous read does not collect a new or moved clue, but survives an unrelated edit', () => {
  const key = createIdentity();
  const first = publish(key, undefined, { type: 'post', story: { ...solo, clue: false } });
  const clue = publish(key, first, { type: 'amend', target: 1, story: solo });
  const edited = publish(key, clue, { type: 'amend', target: 1, story: { ...solo, title: 'Revised' } });
  const moved = publish(key, edited, { type: 'amend', target: 1, story: shared });
  function progress(seq: number, ...events: FeedEvent[]) {
    const item = signal(station, first, ...events);
    return [...frequencies([item], [item.id], { [item.id]: seq }).values()].at(-1)?.count;
  }
  expect(progress(1, clue)).toBe(0);
  expect(progress(2, clue, edited)).toBe(1);
  expect(progress(3, clue, edited, moved)).toBe(0);
  expect(progress(4, clue, edited, moved)).toBe(1);
  const diff = compare(solo, shared, station, 1, 2);
  expect(diff).toContain('midnight-radio');
  expect(diff).not.toContain('Surprise!');
});

test('unknown footers and ordinary text remain readable; clue fields are bounded', () => {
  expect(splitClue({ ...shared, clue: false })).toEqual({ body: shared.body });
  const body = 'Hello\n\n[sideband:clue] {"frequency":"<script>"}';
  expect(splitClue({ clue: true, body })).toEqual({ body, details: {} });
  expect(() => clueBody('Text', { hint: '?'.repeat(121) })).toThrow();
  expect(() => clueBody('Text', { encore: '!'.repeat(1001) })).toThrow();
  expect(() => clueBody('x'.repeat(12000), { frequency: 'abc' })).toThrow();
});

test('desktop shows only real hunts and none for an empty library', () => {
  expect(frequencies([], [], {}, false).size).toBe(0);
  const post = publish(createIdentity(), undefined, { type: 'post', story: solo });
  const hunts = frequencies([signal(0, post), signal(station, post)], [], {}, false);
  expect([...hunts.keys()]).toEqual([`solo:${station}`]);
});
