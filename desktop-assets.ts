import { rm } from 'node:fs/promises';
import { readerAssets } from './reader-assets';

const assets = await readerAssets('desktop');
const dir = '.cache/desktop';
await rm(dir, { recursive: true, force: true });
for (const [path, file] of assets) {
  await Bun.write(dir + (path === '/' ? '/index.html' : path), file);
}
console.log(`Embedded ${assets.size} desktop reader assets.`);
