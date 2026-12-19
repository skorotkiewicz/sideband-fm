import { randomUUID } from 'node:crypto';
import { splitClue } from '../core/clue.js';
import { mkdir, readFile, rename, rm, writeFile, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { answer, line, success, type UI } from './ui.js';
import { z } from 'zod';
import { projectHealth, settings } from './project.js';
import { hash, replay, sync, type Head, type Story } from '../core/protocol.js';
import { entryStory } from '../core/syndication.js';
import { blogUrl, discoverFeed, readXml } from '../reader/discovery.js';
import { json, readManifest, stationUrl, type Source } from '../reader/feed.js';
import { mixtape } from '../reader/mix.js';

// A CLI subscription stores only a canonical address and the last verified tip.
// Never put a reader's interests or trust decisions in the blog project.
const dir = process.env.SIDEBAND_READER_DIR || join(homedir(), '.sideband-fm');
const storage = join(dir, 'stations.json');
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const base = { url: z.string(), name: z.string() };
const signed = z.strictObject({ ...base, pin: hex, seq: z.int().positive(), hash: hex });
const subscriptions = z.array(
  z.union([signed, z.strictObject({ ...base, format: z.enum(['RSS', 'Atom']) })]),
);
type Station = z.infer<typeof subscriptions>[number];
type Tip = Pick<z.infer<typeof signed>, 'pin' | 'seq' | 'hash'>;

async function stations(): Promise<Station[]> {
  try {
    return subscriptions.parse(JSON.parse(await readFile(storage, 'utf8')));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Invalid CLI subscription file. Restore stations.json from backup.');
  }
}

// A concurrent update must not overwrite a newer verified checkpoint.
async function save(previous: Station[], next: Station[]) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const lock = `${storage}.lock`;
  const temp = `${storage}.${randomUUID()}.tmp`;
  await mkdir(lock);
  try {
    if (JSON.stringify(await stations()) !== JSON.stringify(previous))
      throw new Error('Subscriptions changed in another process. Try again.');
    await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(temp, storage);
  } finally {
    await rm(temp, { force: true });
    await rm(lock, { recursive: true });
  }
}

const get = (url: URL) =>
  fetch(stationUrl(url.href), {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });

// readManifest only accepts fixed sibling filenames. This adapter lets the same
// verification path inspect the generated files before a website is deployed.
async function checkLocal(pin?: string, tip?: Tip) {
  const { output } = await settings();
  const read = async (url: URL) => {
    const path = join(output, url.pathname.slice(1));
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > 2_000_000)
      throw new Error(`Not a regular feed file up to 2 MB: ${path}`);
    return new Response(await readFile(path));
  };
  const source = await readManifest('https://local.invalid/feed.json', read);
  if (source.name === 'local.invalid') source.name = 'Local feed';
  return check(source, read, pin, tip);
}

async function check(source: Source, read = get, pin?: string, tip?: Tip) {
  if ((pin && pin !== source.pin) || (tip && tip.pin !== source.pin))
    throw new Error('Station key changed or does not match the expected root.');
  const load = async (file: string) => json(await read(new URL(file, source.url)));
  const head: Head = await load('head.json');
  const events = await load('events.json');
  if (!Array.isArray(events) || events.length !== head?.seq)
    throw new Error('Event count does not match checkpoint.');
  const log = await sync(source.pin, [], head, async (i, n) => events.slice(i, i + n));
  if (tip) {
    if (log.length < tip.seq) throw new Error('Rollback');
    if (hash(log[tip.seq - 1]!) !== tip.hash) throw new Error('Conflicting history');
  }
  const station = { ...source, name: head.profile?.name ?? source.name, seq: head.seq, hash: head.hash };
  return { station, head, posts: replay(log).posts };
}

function report(result: Awaited<ReturnType<typeof check>>, trusted: boolean, ui?: UI) {
  const { station, head, posts } = result;
  const stats = `${line(station.name)} · ${station.seq} verified event${station.seq === 1 ? '' : 's'} · ${posts.size} live post${posts.size === 1 ? '' : 's'}`;
  const root = `Publisher root: ${station.pin}`;
  const warning = 'Unpinned root. Compare it independently; signatures alone do not identify a publisher.';
  const checkpoint = `Head #${station.seq} · ${station.hash}`;
  const expiry = `Valid until ${new Date(head.expires).toISOString()}`;
  if (ui) {
    ui.note(`${root}\n${checkpoint}\n${expiry}`, stats);
    if (!trusted) ui.log.warn(warning);
  } else {
    console.log(`✓ ${stats}`);
    console.log(root);
    if (!trusted) console.log(warning);
    console.log(`✓ ${checkpoint}\n✓ ${expiry}`);
  }
}

export async function verifyFeed(raw?: string, pin?: string) {
  if (!raw) {
    report(await checkLocal(pin), !!pin);
    return;
  }
  const source = await discoverFeed(raw, get);
  if (!('pin' in source)) throw new Error(`Unsigned ${source.format}. No Sideband signatures to verify.`);
  const saved = (await stations()).find((s) => s.url === source.url);
  const tip = saved && 'pin' in saved ? saved : undefined;
  report(await check(source, get, pin, tip), !!(pin || tip));
}

export async function doctor(raw?: string, ui?: UI) {
  ui?.intro('Sideband FM · Station health');
  const tip = await projectHealth(ui);
  const built = await checkLocal(tip.pin, tip);
  if (built.station.seq !== tip.seq)
    throw new Error('Local output is ahead of private history. Restore your latest backup.');
  success(ui, 'Local manifest and signed history agree');
  report(built, true, ui);
  if (raw) {
    const remote = await discoverFeed(raw, get);
    if (!('pin' in remote)) throw new Error('Expected a signed Sideband deployment.');
    const live = await check(remote, get, tip.pin, tip);
    if (live.head.signature !== built.head.signature)
      throw new Error('Deployed checkpoint differs from local build.');
    success(ui, 'Deployed feed matches the local checkpoint');
  }
  ui?.outro('All station checks passed.');
}

async function confirm(ui: UI, message: string) {
  const yes = answer(await ui.confirm({ message, initialValue: false }));
  if (!yes) ui.outro('No subscription changes.');
  return yes;
}

async function refresh(saved: Station) {
  if ('pin' in saved) return check(await readManifest(saved.url, get), get, saved.pin, saved);
  const feed = await readXml(saved.url, get);
  if (feed.format !== saved.format) throw new Error('Feed format changed.');
  return feed;
}

export async function tune(raw?: string, pin?: string, unsigned = false, remove = false, ui?: UI) {
  const list = await stations();
  if (!raw) {
    if (remove || pin || unsigned) throw new Error('Specify a feed URL.');
    for (const s of list)
      console.log(`${line(s.name)} · ${'pin' in s ? s.pin : `Unsigned ${s.format}`} · ${line(s.url)}`);
    if (!list.length) console.log('No CLI subscriptions. Run sideband-fm tune URL.');
    return;
  }
  const url = blogUrl(raw).href;
  if (remove) {
    const next = list.filter((s) => s.url !== url);
    if (list.length === next.length) throw new Error('Use the exact feed URL listed by tune.');
    await save(list, next);
    console.log('Removed CLI subscription and checkpoint.');
    return;
  }
  ui?.intro('Sideband FM · Tune in');
  const source = await discoverFeed(raw, get);
  ui?.log.info(line(source.url));
  const known = list.find((s) => s.url === source.url);
  let station: Station;
  if ('pin' in source) {
    if (unsigned) throw new Error('This is a signed feed. Omit --unsigned.');
    const tip = known && 'pin' in known ? known : undefined;
    const verified = await check(source, get, pin, tip);
    station = verified.station;
    report(verified, !!(pin || tip), ui);
    if (!tip && !pin) {
      if (!ui) throw new Error('Confirm the root independently and repeat tune with --pin ROOT.');
      if (!(await confirm(ui, 'Have you confirmed this root and want to pin it?'))) return;
    }
  } else {
    if (pin || (known && (!('format' in known) || known.format !== source.format)))
      throw new Error('Refusing to replace a pinned station with an unsigned or different feed.');
    if (!known && !unsigned) {
      if (!ui) throw new Error(`Unsigned ${source.format}. Pass --unsigned to subscribe.`);
      if (!(await confirm(ui, `Subscribe to unsigned ${source.format} from ${line(source.url)}?`))) return;
    }
    station = { url: source.url, name: source.name, format: source.format };
  }
  await save(list, known ? list.map((s) => (s === known ? station : s)) : [...list, station]);
  const result = `${known ? 'Updated' : 'Tuned in'}: ${line(station.name)} · ${line(station.url)}`;
  if (ui) ui.outro(result);
  else console.log(result);
}

type Track = Pick<Story, 'title' | 'minutes' | 'topic' | 'summary'> & {
  id: string;
  station: number;
  source: string;
  link?: string;
  body: string;
};

export async function remix(minutes: number, topic: string, read: boolean, ui?: UI) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240)
    throw new Error('Choose a budget of 1–240 minutes.');
  const list = await stations();
  if (!list.length) throw new Error('No CLI subscriptions. Run sideband-fm tune URL first.');
  if (ui) {
    ui.intro('Sideband FM · Remix');
    const budget = answer(
      await ui.text({
        message: 'Reading budget in minutes',
        placeholder: '10',
        defaultValue: '10',
        validate: (input) => {
          const n = Number(input || 10);
          if (!Number.isInteger(n) || n < 1 || n > 240) return 'Choose a budget of 1–240 minutes.';
        },
      }),
    );
    minutes = Number(budget);
    topic = answer(
      await ui.select({
        message: 'Preferred topic',
        options: ['Any', 'Culture', 'Nature', 'Design', 'Tech'].map((value) => ({ value, label: value })),
      }),
    );
    ui.outro('Refreshing your stations…');
  }
  const next = [...list];
  const tracks: Track[] = [];
  for (const [station, saved] of list.entries()) {
    try {
      const feed = await refresh(saved);
      if ('posts' in feed) {
        next[station] = feed.station;
        for (const [id, { story }] of [...feed.posts].reverse())
          tracks.push({
            title: story.title,
            topic: story.topic,
            minutes: story.minutes,
            summary: story.summary,
            body: splitClue(story).body,
            id: `${station}-${id}`,
            station,
            source: feed.station.name,
          });
      } else {
        for (const entry of feed.entries)
          tracks.push({
            ...entryStory(entry),
            id: `${station}-${entry.id}`,
            station,
            source: `${feed.name} · Unsigned ${feed.format}`,
            link: entry.link,
          });
      }
    } catch (error) {
      console.error(`Skipped ${line(saved.name)}: ${line((error as Error).message)}`);
      process.exitCode = 1;
    }
  }
  if (next.some((s, i) => s !== list[i])) await save(list, next);
  const mix = mixtape(tracks, [], minutes, topic, true);
  if (!mix.length) throw new Error('No available stories fit this budget.');
  console.log(
    `♫ Mixtape · ${mix.length} tracks · ${mix.reduce((n, item) => n + item.minutes, 0)}/${minutes} min`,
  );
  for (const [i, t] of mix.entries()) {
    console.log(`\n${i + 1}. ${line(t.title)} · ${line(t.source)} · ${t.minutes} min`);
    console.log(read ? t.body.split('\n').map(line).join('\n') : line(t.summary));
    if (t.link) console.log(line(t.link));
  }
}
