import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MAX_COVER_BYTES,
  createIdentity,
  publish,
  replay,
  signHead,
  sync,
  type FeedEvent,
  type Story,
} from './index.js';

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

// Accept a single standalone Markdown image next to the post. Never read arbitrary
// paths or follow a link out of the posts directory when signing user content.
async function readCover(
  source: string,
  filename: string,
  alt: string,
): Promise<NonNullable<Story['image']>> {
  if (!/^[a-z0-9][a-z0-9_.-]*\.(?:png|jpe?g|webp)$/i.test(filename)) {
    throw new Error('Use a local PNG, JPEG or WebP filename next to the Markdown post.');
  }
  const path = join(source, filename);
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX_COVER_BYTES)
    throw new Error(`Cover must be a regular file up to 192 KiB: ${filename}`);
  const data = await readFile(path);
  const type = /\.png$/i.test(filename)
    ? 'image/png'
    : /\.webp$/i.test(filename)
      ? 'image/webp'
      : 'image/jpeg';
  const valid =
    type === 'image/png'
      ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      : type === 'image/webp'
        ? data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP'
        : data.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (!valid) throw new Error(`Cover does not match the image type: ${filename}`);
  return { type, alt, data: data.toString('base64') };
}

async function markdown(source: string, file: string): Promise<Story> {
  const text = (await readFile(join(source, file), 'utf8')).trim();
  const cover = /^!\[([^\]\r\n]*)\]\((?:\.\/)?([^()\r\n]+)\)[ \t]*$/m.exec(text);
  const image = cover ? await readCover(source, cover[2]!, cover[1]!) : undefined;
  const body = cover ? text.replace(cover[0], '').trim() || image?.alt || file.slice(0, -3) : text;
  const title = /^#\s+([^\n]+)/.exec(body)?.[1]?.trim() || file.slice(0, -3);
  const summary =
    body
      .replace(/^# [^\n]*\n?/, '')
      .trim()
      .slice(0, 400)
      .toWellFormed() || title;
  const minutes = Math.max(1, Math.ceil(body.split(/\s+/).length / 220));
  return { title, summary, body, minutes, topic: 'Tech', art: 0, clue: false, ...(image ? { image } : {}) };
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
      const story = await markdown(source, file);
      const target = files.get(file);
      if (target === undefined) {
        log.push(publish(key, log.at(-1), { type: 'post', story }));
        files.set(file, log.length);
      } else {
        const previous = posts.get(target)?.story;
        if (
          previous?.body === story.body &&
          previous.image?.data === story.image?.data &&
          previous.image?.alt === story.image?.alt &&
          previous.image?.type === story.image?.type
        )
          continue;
        log.push(publish(key, log.at(-1), { type: 'amend', target, story }));
      }
    }
    if (!log.length) throw new Error('No Markdown posts found');
    if (Buffer.byteLength(JSON.stringify(log)) > 2_000_000) {
      throw new Error(
        'Feed exceeds the current reader limit of 2 MB. Reduce the cover size before publishing.',
      );
    }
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
