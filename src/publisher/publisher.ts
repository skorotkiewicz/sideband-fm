import { parse } from 'yaml';
import { z } from 'zod';
import { clueBody, clueDetails } from '../core/clue.js';
import { activeSigner, history, pendingRotation, withLock, writeJSON } from './state.js';
import { lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { clip, entryStory, fingerprint, MAX_XML, parseSyndication } from '../core/syndication.js';
import { readText } from '../network/read-text.js';
import {
  MAX_COVER_BYTES,
  publish,
  replay,
  signHead,
  type FeedEvent,
  type Head,
  type Identity,
  type Story,
} from '../core/protocol.js';

export type SidebandOptions = {
  source: string;
  output: string;
  name?: string;
  url?: string;
};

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

const clueHeader = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  clue: z.boolean(),
  ...clueDetails.shape,
});

// Only opt in when the post declares a clue. Existing Markdown (including
// unrelated front matter) must not acquire an amendment just by rebuilding.
function frontMatter(text: string, file: string) {
  const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!header) {
    if (/^---[ \t]*\r?\n/.test(text) && /^clue[ \t]*:/m.test(text))
      throw new Error(`Unclosed clue front matter in ${file}.`);
    return { text, clue: false };
  }
  if (!/^clue[ \t]*:/m.test(header[1]!)) return { text, clue: false };
  try {
    if (Buffer.byteLength(header[1]!) > 8192) throw new Error('Front matter exceeds 8 KiB.');
    const parsed = parse(header[1]!, { maxAliasCount: 0 });
    const { title, clue, ...details } = clueHeader.parse(parsed);
    return { text: text.slice(header[0].length).trim(), title, clue, details };
  } catch (error) {
    throw new Error(
      `Invalid clue front matter in ${file}: ${error instanceof Error ? error.message : error}`,
    );
  }
}

async function markdown(source: string, file: string): Promise<Story> {
  const {
    text,
    title: heading,
    clue,
    details,
  } = frontMatter((await readFile(join(source, file), 'utf8')).trim(), file);
  const cover = /^!\[([^\]\r\n]*)\]\((?:\.\/)?([^()\r\n]+)\)[ \t]*$/m.exec(text);
  const image = cover ? await readCover(source, cover[2]!, cover[1]!) : undefined;
  const body = cover ? text.replace(cover[0], '').trim() || image?.alt || file.slice(0, -3) : text;
  const title = heading || /^#\s+([^\n]+)/.exec(body)?.[1]?.trim() || file.slice(0, -3);
  const summary =
    body
      .replace(/^# [^\n]*\n?/, '')
      .trim()
      .slice(0, 400)
      .toWellFormed() || title;
  const minutes = Math.max(1, Math.ceil(body.split(/\s+/).length / 220));
  return {
    title,
    summary,
    body: clue ? clueBody(body, details!) : body,
    minutes,
    topic: 'Tech',
    art: 0,
    clue,
    ...(image ? { image } : {}),
  };
}

// A remote source is an explicit build setting, never an address taken from
// the XML. Never fetch linked articles, media, or redirect destinations.
async function inputs(source: string, url?: string) {
  const remote = URL.parse(source);
  let xml: string;
  if (remote) {
    const local = remote.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(remote.hostname);
    if (remote.username || remote.password || (!local && remote.protocol !== 'https:'))
      throw new Error('Use an HTTPS feed URL without credentials or a local XML file.');
    const response = await fetch(remote, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10000),
    });
    xml = await readText(response, MAX_XML);
  } else {
    const stat = await lstat(source);
    if (stat.isDirectory()) {
      const files = (await readdir(source, { withFileTypes: true }))
        .filter((e) => e.isFile() && e.name.endsWith('.md'))
        .map((e) => e.name)
        .sort();
      return { posts: files.map((file) => ({ file, read: () => markdown(source, file) })) };
    }
    if (!stat.isFile() || stat.size > MAX_XML) throw new Error('Use a regular XML file up to 2 MB.');
    xml = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(source));
  }
  const feed = parseSyndication(xml, remote?.href ?? url);
  const prefix = 'xml:' + fingerprint(remote?.href ?? normalize(source)) + ':';
  const posts = feed.entries
    .slice()
    .sort((a, b) => a.time - b.time)
    .map((entry) => {
      const credit = [
        `Imported from ${feed.name} (unsigned ${feed.format})`,
        entry.author,
        entry.time ? new Date(entry.time).toISOString() : '',
        entry.link ?? remote?.origin,
      ]
        .filter(Boolean)
        .join(' · ');
      const body = `${clip(entry.body, 12000 - credit.length - 2)}\n\n${credit}`;
      return { file: prefix + entry.id, read: () => entryStory(entry, body) };
    });
  return { name: feed.name, posts };
}

/** Publish Markdown or sign attributed copies of RSS and Atom entries. */
export async function sideband(options: SidebandOptions) {
  return (await broadcast(options)).head;
}

// Collect the CLI report inside the build lock. The public API still returns a Head.
export async function broadcast(options: SidebandOptions) {
  return withLock(async () => {
    const key = await activeSigner();
    const result = await prepareBroadcast(options, key, await history(key.pin));
    await mkdir(options.output, { recursive: true });
    await writeJSON('.sideband/history.json', result.snapshot);
    await writeFeed(options.output, result);
    return { head: result.snapshot.head, counts: result.counts };
  });
}

// CI supplies an authenticated snapshot and a delegated identity in memory.
// Local builds use the same event generation inside the existing file lock.
export async function prepareBroadcast(
  { source, name, url }: SidebandOptions,
  key: Identity,
  { log, files, head: previous }: { log: FeedEvent[]; files: Map<string, number>; head?: Head },
) {
  const canSign = () => {
    if (key.grant && (Date.now() < key.grant.issued || Date.now() >= key.grant.expires))
      throw new Error('Signing key is not current. Check the clock or run sideband-fm rotate.');
  };
  canSign();
  if (pendingRotation(key, log)) log.push(publish(key, log.at(-1), { type: 'rotate' }));
  const { posts } = replay(log);
  const input = await inputs(source, url);
  if ('name' in input) name ??= input.name;
  const counts = { added: 0, amended: 0, unchanged: 0, clues: 0 };
  for (const { file, read } of input.posts) {
    const story = await read();
    if (story.clue) counts.clues++;
    const target = files.get(file);
    if (target === undefined) {
      log.push(publish(key, log.at(-1), { type: 'post', story }));
      files.set(file, log.length);
      counts.added++;
    } else {
      const published = posts.get(target)?.story;
      if (isDeepStrictEqual(published, story)) {
        counts.unchanged++;
        continue;
      }
      counts.amended++;
      log.push(publish(key, log.at(-1), { type: 'amend', target, story }));
    }
  }
  if (!log.length) throw new Error('No posts found');
  if (Buffer.byteLength(JSON.stringify(log)) > 2_000_000) {
    throw new Error(
      'Feed exceeds the current reader limit of 2 MB. Reduce the cover size before publishing.',
    );
  }
  canSign();
  const profile =
    key.grant && name?.trim() ? { name: clip(name.trim(), 80), ...(url && { url }) } : undefined;
  // A scheduled build can reuse a verified head until the three-day refresh
  // window. A near-expiry grant may cap both heads at the same instant.
  const expires = Math.min(Date.now() + 7 * 86400_000, key.grant?.expires ?? Infinity);
  const reuse =
    previous &&
    previous.seq === log.length &&
    isDeepStrictEqual(previous.profile, profile) &&
    (previous.expires > Date.now() + 3 * 86400_000 || previous.expires === expires);
  const head = reuse ? previous : signHead(key, log.at(-1)!, expires, profile);
  return {
    snapshot: { head, log, files: [...files] },
    manifest: { name, url, pin: key.pin, head: 'head.json', events: 'events.json' },
    counts,
  };
}

export async function writeFeed(output: string, result: Awaited<ReturnType<typeof prepareBroadcast>>) {
  await writeJSON(join(output, 'events.json'), result.snapshot.log);
  await writeJSON(join(output, 'head.json'), result.snapshot.head);
  await writeJSON(join(output, 'feed.json'), result.manifest);
}
