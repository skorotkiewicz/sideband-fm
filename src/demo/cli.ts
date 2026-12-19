import { feeds } from './demo';
import { replay, signHead, sync } from '../core/protocol';
import { bundle, openBundle } from '../core/bundle';
import { mixtape } from '../reader/mix';
import { stations } from './stations';

// No HTTP or browser required. Uses the same demo keys as the local server.
const items = (
  await Promise.all(
    feeds.map(async ({ key, log }, station) => {
      const events = await sync(key.pin, [], signHead(key, log.at(-1)!), async (i, n) => log.slice(i, i + n));
      return [...replay(events).posts].map(([seq, post]) => ({
        ...post.story,
        versions: post.versions,
        station,
        id: `${station}-${seq}`,
        time: post.versions[0]!.time,
      }));
    }),
  )
).flat();
const mix = mixtape(
  items.filter((s) => s.clue),
  [],
  5,
  'Any',
  false,
);
console.log('Sideband • 5-minute treasure hunt');
for (const signal of mix)
  console.log(`${signal.minutes} min · ${stations[signal.station]} — ${signal.title}`);
const verified = openBundle(bundle(mix));
const clues = new Set(
  verified.filter((s) => s.clue && feeds.some((f) => f.key.pin === s.pin)).map((s) => s.pin),
);
console.log(`Offline bundle: ${verified.length} signatures verified`);
if (clues.size === 3) console.log('Encore unlocked!\n' + items.find((s) => s.station === 6)!.body);
