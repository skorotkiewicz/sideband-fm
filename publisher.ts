import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createIdentity, publish, replay, signHead, sync, type FeedEvent, type Story } from './index.js';

export type SidebandOptions = {
  source: string;
  output: string;
  name?: string;
  url?: string;
};

async function writeJSON(path: string, value: unknown) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value), { flag: 'wx' });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

async function history(pin: string) {
  try {
    const saved = JSON.parse(await readFile('.sideband/history.json', 'utf8'));
    // The local checkpoint can be expired between builds, but must still be authentic.
    const checked = await sync(pin, [], saved.head, async (i, n) => saved.log.slice(i, i + n), 0);
    if (checked.length !== saved.log.length) throw new Error('Invalid local history');
    return { log: checked, files: new Map<string, number>(saved.files) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { log: [] as FeedEvent[], files: new Map<string, number>() };
  }
}

function markdown(file: string, text: string): Story {
  const body = text.trim();
  const title = /^#\s+([^\n]+)/.exec(body)?.[1]?.trim() || file.slice(0, -3);
  const summary =
    body
      .replace(/^# [^\n]*\n?/, '')
      .trim()
      .slice(0, 400)
      .toWellFormed() || title;
  const minutes = Math.max(1, Math.ceil(body.split(/\s+/).length / 220));
  return { title, summary, body, minutes, topic: 'Tech', art: 0, clue: false };
}

/** Publish local Markdown as a static feed. Run from the initialized blog project. */
export async function sideband({ source, output, name, url }: SidebandOptions) {
  const secret = await readFile('.sideband/secret', 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT')
      throw new Error('Missing signing key. Run bunx sideband-fm init in your blog project first.');
    throw error;
  });
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('Invalid Sideband secret');
  const key = createIdentity(Buffer.from(secret, 'hex'));
  // One writer per identity. A clean site build may delete the public output, not the history.
  const lock = '.sideband/build.lock';
  await mkdir(lock);
  try {
    const { log, files } = await history(key.pin);
    const { posts } = replay(log);
    const entries = await readdir(source, { withFileTypes: true });
    const names = entries
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => e.name)
      .sort();
    for (const file of names) {
      const story = markdown(file, await readFile(join(source, file), 'utf8'));
      const target = files.get(file);
      if (target === undefined) {
        log.push(publish(key, log.at(-1), { type: 'post', story }));
        files.set(file, log.length);
      } else if (posts.get(target)?.story.body !== story.body) {
        log.push(publish(key, log.at(-1), { type: 'amend', target, story }));
      }
    }
    if (!log.length) throw new Error('No Markdown posts found');
    const head = signHead(key, log.at(-1)!, Date.now() + 7 * 86400_000);
    await mkdir(output, { recursive: true });
    await writeJSON('.sideband/history.json', { head, log, files: [...files] });
    await writeJSON(join(output, 'events.json'), log);
    await writeJSON(join(output, 'head.json'), head);
    await writeJSON(join(output, 'feed.json'), {
      name,
      url,
      pin: key.pin,
      head: 'head.json',
      events: 'events.json',
    });
    return head;
  } finally {
    await rmdir(lock);
  }
}
