import { rm } from 'node:fs/promises';
import { feeds } from './demo';
import { signHead } from './index';
import { readerAssets } from './reader-assets';

// Only the public records cross into the desktop build. No development secrets,
// project state, npm dist files or Bun server are bundled with the webview.
const demos = feeds.map(({ key, log }) => ({ head: signHead(key, log.at(-1)!), log }));
const assets = await readerAssets('./web/desktop.ts', { __SIDEBAND_DEMOS__: JSON.stringify(demos) });
const dir = '.cache/desktop';
await rm(dir, { recursive: true, force: true });
for (const [path, file] of assets) {
  await Bun.write(dir + (path === '/' ? '/index.html' : path), file);
}
console.log(`Embedded ${assets.size} reader assets and ${demos.length} offline demo stations.`);
