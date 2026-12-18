#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { createIdentity } from './index.js';

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === 'init') {
  const { secret, pin } = createIdentity();
  try {
    // Exclusive creation: never rotate an existing publisher's identity on init.
    await mkdir('.sideband', { mode: 0o700 });
    await writeFile('.sideband/.gitignore', '*\n', { flag: 'wx' });
    await writeFile('.sideband/secret', Buffer.from(secret).toString('hex'), { mode: 0o600, flag: 'wx' });
    console.log(`Sideband initialized. Public key: ${pin}`);
    console.log('Back up .sideband/ privately. Never deploy it with your blog.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    console.error('.sideband already exists. Nothing was overwritten.');
    process.exitCode = 1;
  }
} else {
  console.log('Usage: bunx sideband-fm init');
  if (args.length && args[0] !== '--help' && args[0] !== '-h') process.exitCode = 1;
}
