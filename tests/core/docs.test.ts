import { expect, test } from 'bun:test';
import { hash, replay, sync } from '../../src/core/protocol';
import sample from '../../docs/vectors.json';

// Treat the published bytes as a compatibility fixture, not a moving snapshot.
test('documentation vector: verify a root-signed post, rotation and amendment', async () => {
  const pin = sample['feed.json'].pin;
  const head = sample['head.json'];
  const events = sample['events.json'];
  const pull = async (after: number, limit: number) => events.slice(after, after + limit);
  const log = await sync(pin, [], head, pull, sample.verifyAt);
  expect(log.map(hash)).toEqual(sample.hashes);
  expect(log.map((e) => e.payload.type)).toEqual(['post', 'rotate', 'amend']);
  const { posts } = replay(log);
  expect(posts.size).toBe(1);
  expect(posts.get(1)?.versions).toHaveLength(2);
  const page = await Bun.file(new URL('../../docs/index.html', import.meta.url)).text();
  expect(page).toContain(head.hash);
  expect(page).toContain(pin);
  expect(page).toContain(String(sample.verifyAt));
});

test('documentation vector: reject altered, incomplete and expired updates', async () => {
  const pin = sample['feed.json'].pin;
  const head = sample['head.json'];
  const events = sample['events.json'];
  const altered = JSON.parse(JSON.stringify(events).replace('First transmission', 'Changed'));
  await expect(sync(pin, [], head, async () => altered, sample.verifyAt)).rejects.toThrow('signature');
  await expect(sync(pin, [], head, async () => [events[0], events[2]], sample.verifyAt)).rejects.toThrow(
    'batch',
  );
  await expect(sync(pin, [], head, async () => events, head.expires)).rejects.toThrow('Expired');
});
