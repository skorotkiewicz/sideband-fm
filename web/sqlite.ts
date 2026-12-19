import { stations as demos } from '../src/demo/stations';

// Persist one JSON record per library setting or feed snapshot. The reader
// verifies signed logs and validates XML entries after loading, as on the web.
type Records = Record<string, string>;
type Changes = Record<string, string | null>;
export type Database = {
  load(): Promise<{ revision: number; migrated: boolean; records: Records }>;
  write(revision: number, changes: Changes): Promise<void>;
  migrated(): Promise<void>;
};

const settings = new Set([
  'subscriptions',
  'following',
  'saved',
  'history',
  'readRevisions',
  'budget',
  'mood',
  'pins',
]);

export async function openLibrary(db: Database, legacy: () => Storage, onFailure: (e: unknown) => void) {
  let { revision, migrated, records } = await db.load();
  if (!migrated) {
    const old = legacy();
    const keys = Array.from({ length: old.length }, (_, i) => old.key(i)!).filter(
      (key) => settings.has(key) || /^[a-f0-9]{64}$/.test(key) || key.startsWith('xml:'),
    );
    // Revision zero means no import has committed. If cleanup was interrupted,
    // only retry cleanup, never resurrect old WebKit values over SQLite data.
    if (revision === 0) {
      records = Object.fromEntries(keys.map((key) => [key, old.getItem(key)!]));
      await db.write(0, records);
      revision++;
    }
    for (const key of keys) old.removeItem(key);
    await db.migrated();
  }

  // Group synchronous changes from a single action (e.g. removing a station,
  // its cached log and its bookmarks). Serialize commits even during sync.
  let pending: Changes | undefined;
  let tail = Promise.resolve();
  let failed = false;
  function update(key: string, value: string | null) {
    if (failed || (records[key] ?? null) === value) return;
    if (value === null) delete records[key];
    else records[key] = value;
    if (!pending) {
      pending = {};
      queueMicrotask(() => {
        const changes = pending!;
        pending = undefined;
        tail = tail
          .then(async () => {
            if (failed) return;
            await db.write(revision, changes);
            revision++;
          })
          .catch((error) => {
            failed = true;
            onFailure(error);
          });
      });
    }
    pending[key] = value;
  }
  // Desktop formerly reserved the first seven IDs for bundled stations.
  // Retire only those references; external subscription slots must not shift.
  const keep = (id: string) => Number(id.split('-', 1)[0]) >= demos.length;
  if (records.following) {
    const following: number[] = JSON.parse(records.following);
    update('following', JSON.stringify(following.filter((i) => i >= demos.length)));
  }
  for (const key of ['saved', 'history']) {
    if (!records[key]) continue;
    const ids: string[] = JSON.parse(records[key]);
    update(key, JSON.stringify(ids.filter(keep)));
  }
  if (records.readRevisions) {
    const revisions = Object.entries(JSON.parse(records.readRevisions));
    update('readRevisions', JSON.stringify(Object.fromEntries(revisions.filter(([id]) => keep(id)))));
  }

  return {
    getItem: (key: string) => records[key] ?? null,
    setItem: (key: string, value: string) => update(key, value),
    removeItem: (key: string) => update(key, null),
    async flush() {
      do {
        await Promise.resolve(); // queue the current action first
        const last = tail;
        await last;
        if (tail === last && !pending) return;
      } while (true);
    },
  };
}
