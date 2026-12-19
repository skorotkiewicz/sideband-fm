import { test, expect } from 'bun:test';
import { type Database, openLibrary } from '../../web/sqlite';

const unused = (): never => {
  throw Error('Unexpected access');
};
function legacy() {
  const data = new Map([
    ['history', '["7-1"]'],
    ['other', 'keep'],
    ['xml:https://blog/rss.xml', '[]'],
    ['a'.repeat(64), '{}'],
  ]);
  return {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => data.delete(key),
    setItem: unused,
    clear: unused,
  } satisfies Storage;
}

test('import commits before clearing only reader keys; failed imports remain recoverable', async () => {
  const old = legacy();
  const db: Database = {
    load: async () => ({ revision: 0, migrated: false, records: {} }),
    write: unused,
    migrated: unused,
  };
  await expect(openLibrary(db, () => old, unused)).rejects.toThrow();
  expect(old.length).toBe(4);
  db.write = async (version, changes) => {
    expect(version).toBe(0);
    expect(old.length).toBe(4);
    expect(changes).toEqual({ history: '["7-1"]', 'xml:https://blog/rss.xml': '[]', ['a'.repeat(64)]: '{}' });
  };
  db.migrated = async () => {
    expect(old.length).toBe(1);
  };
  const store = await openLibrary(db, () => old, unused);
  expect(store.getItem('history')).toBe('["7-1"]');
  expect(old.getItem('other')).toBe('keep');
});

test('an interrupted cleanup never imports stale WebKit records again', async () => {
  const old = legacy();
  const db: Database = {
    load: async () => ({ revision: 1, migrated: false, records: { history: '[]' } }),
    write: unused,
    migrated: async () => {},
  };
  const store = await openLibrary(db, () => old, unused);
  expect(store.getItem('history')).toBe('[]');
  expect(old.length).toBe(1);
});

test('after migration use only SQLite and flush related actions in order', async () => {
  const commits: unknown[] = [];
  const db: Database = {
    load: async () => ({ revision: 5, migrated: true, records: { saved: '[]', subscriptions: '[{}]' } }),
    migrated: unused,
    write: async (revision, changes) => {
      await Bun.sleep(3);
      commits.push([revision, changes]);
    },
  };
  const store = await openLibrary(db, unused, unused);
  store.setItem('saved', '[]');
  store.setItem('saved', '["7-1"]');
  await Promise.resolve();
  store.setItem('subscriptions', '[null]');
  store.removeItem('saved');
  await store.flush();
  expect(commits).toEqual([
    [5, { saved: '["7-1"]' }],
    [6, { subscriptions: '[null]', saved: null }],
  ]);
});

test('retiring desktop demos leaves external station numbers, pins and revision IDs intact', async () => {
  const subscriptions = JSON.stringify([null, { name: 'Blog', pin: 'a'.repeat(64) }]);
  const writes: unknown[] = [];
  const db: Database = {
    load: async () => ({
      revision: 2,
      migrated: true,
      records: {
        subscriptions,
        following: '[0,4,8]',
        history: '["1-2","8-3"]',
        saved: '["8-3","6-1"]',
        readRevisions: '{"6-1":1,"8-3":5}',
      },
    }),
    migrated: unused,
    write: async (_, changes) => {
      writes.push(changes);
    },
  };
  const library = await openLibrary(db, unused, unused);
  await library.flush();
  expect(library.getItem('subscriptions')).toBe(subscriptions);
  expect(writes).toEqual([
    { following: '[8]', history: '["8-3"]', saved: '["8-3"]', readRevisions: '{"8-3":5}' },
  ]);
});
