import { describe, expect, test } from 'bun:test';
import { createIdentity, publish, replay, signHead, sync, verify, type FeedEvent, type Story } from '../../src/core/protocol';
import { mixtape } from '../../src/reader/mix';

const key = createIdentity(new Uint8Array(32));
const { pin } = key;
const story: Story = {
  title: 'The first signal',
  summary: 'Test summary',
  topic: 'Tech',
  body: 'Hello, world.',
  minutes: 2,
  art: 0,
  clue: false,
};
const first = publish(key, undefined, { type: 'post', story }, 1000);
const edit = publish(key, first, { type: 'amend', target: 1, story: { ...story, title: 'Edited' } }, 1001);
const retract = publish(key, edit, { type: 'retract', target: 1 }, 1002);

describe('signed events', () => {
  test('matches the fixed v1 signature and verifies after a JSON round trip', () => {
    const event = publish(key, undefined, { type: 'move', host: 'https://demo.example' }, 1);
    expect(event.signature).toBe(
      '7d416c5ef723baf0ba1d01c5574b57cf86cbb15d1e8f6c39b73232351a85e938f1c4e44850fde15ac7685e6e6f485069b713d62d78b5dfddbf919fd9ebc9070d',
    );
    expect(verify(pin, JSON.parse(JSON.stringify(event)))).toEqual(event);
    expect(replay([event]).host).toBe('https://demo.example');
  });
  test('rejects unknown fields, oversized text and broken Unicode', () => {
    expect(() => verify(pin, { ...first, html: 'not signed' })).toThrow();
    for (const body of ['x'.repeat(12001), '\uD800'])
      expect(() => publish(key, first, { type: 'post', story: { ...story, body } })).toThrow();
  });
  test('rejects the wrong key, tampering, missing events and a fork', () => {
    expect(() => verify(createIdentity().pin, first)).toThrow('Untrusted');
    expect(() => verify(pin, { ...first, time: 1 })).toThrow('signature');
    expect(() => verify(pin, retract, first)).toThrow('Gap');
    const fork = publish(key, undefined, { type: 'post', story }, 999);
    expect(() => verify(pin, edit, fork)).toThrow('conflicting');
  });
  test('replays edits with provenance and keeps retractions final', () => {
    const revised = replay([first, edit]).posts.get(1)!;
    expect(revised.story.title).toBe('Edited');
    expect(revised.versions).toEqual([first, edit]);
    const lateEdit = publish(key, retract, { type: 'amend', target: 1, story });
    expect(replay([first, edit, retract, lateEdit]).posts.size).toBe(0);
  });
});

describe('incremental sync', () => {
  test('corrupt last event leaves the log and cursor untouched', async () => {
    const log = [first];
    await expect(
      sync(pin, log, signHead(key, retract), async () => [edit, { ...retract, time: 1 }]),
    ).rejects.toThrow('signature');
    expect(log).toEqual([first]);
    expect(await sync(pin, log, signHead(key, retract), async () => [edit, retract])).toEqual([
      first,
      edit,
      retract,
    ]);
  });
  test('rejects stale, forged, conflicting and rolled back heads before pulling', async () => {
    const fork = publish(key, first, { type: 'retract', target: 1 });
    const pull = async () => {
      throw Error('unexpected pull');
    };
    const log = [first, edit];
    await expect(sync(pin, log, signHead(key, edit, 10), pull, 10)).rejects.toThrow('Expired');
    await expect(sync(pin, log, { ...signHead(key, edit), seq: 8 }, pull)).rejects.toThrow('signature');
    await expect(sync(pin, log, signHead(key, fork), pull)).rejects.toThrow('Conflicting');
    await expect(sync(pin, log, signHead(key, first), pull)).rejects.toThrow('Rollback');
    expect(await sync(pin, log, signHead(key, edit), pull)).toEqual(log);
  });
  test('requests only 10 new events after 10,000', async () => {
    const log: FeedEvent[] = [];
    for (let i = 0; i < 10010; i++) log.push(publish(key, log.at(-1), { type: 'post', story }));
    const pulls: number[][] = [];
    const result = await sync(pin, log.slice(0, 10000), signHead(key, log.at(-1)!), async (after, n) => {
      pulls.push([after, n]);
      return log.slice(after, after + n);
    });
    expect(pulls).toEqual([[10000, 10]]);
    expect(result.length).toBe(10010);
  }, 30000);
});

test('mixtape honors the budget, skips read posts and includes a neglected station', () => {
  const items = [0, 1, 2, 3].map((station) => ({
    ...story,
    id: `${station}-1`,
    station,
    versions: [first],
    time: 1000,
  }));
  const mix = mixtape(items, ['0-1', '1-2', '2-2'], 5, 'Tech', false);
  expect(mix.map((s) => s.id)).toEqual(['1-1', '3-1']);
});

test('offline bundles include only signed revisions and reject edited text', async () => {
  const { bundle, openBundle } = await import('../../src/core/bundle');
  const raw = bundle([{ versions: [first, edit] }]);
  expect(openBundle(raw)).toEqual([{ ...story, title: 'Edited', pin }]);
  expect(() => openBundle(raw.replace('Edited', 'Altered'))).toThrow('signature');
  expect(() => openBundle(bundle([{ versions: [edit] }]))).toThrow('revision');
});
