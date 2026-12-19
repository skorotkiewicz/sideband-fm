import { createInterface } from 'node:readline/promises';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { diffLines } from 'diff';
import { z } from 'zod';
import { splitClue } from './clue.js';
import { hash, replay, type Story } from './index.js';
import { broadcast, type SidebandOptions } from './publisher.js';
import { activeSigner, history, initialize, pendingRotation } from './publisher-state.js';

// Never render terminal commands or forged lines from feed metadata.
export function line(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ');
}

export const interactive = !!(process.stdin.isTTY && process.stdout.isTTY);
const configPath = 'sideband.config.json';
const defaults = { source: './posts', output: './public/sideband' };
const field = z.string().trim().min(1);
const noCredentials = (value: string) => {
  const u = URL.parse(value);
  return !u?.username && !u?.password;
};
const config = z.strictObject({
  name: field.max(80).optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine(noCredentials)
    .optional(),
  source: field.refine(noCredentials, 'Remove URL credentials.'),
  output: field,
});

function validate(input: unknown): SidebandOptions {
  const parsed = config.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`Invalid ${configPath} (${issue.path.join('.') || 'fields'}): ${issue.message}`);
  }
  const dest = resolve(parsed.data.output) + sep;
  const state = resolve('.sideband') + sep;
  if (state.startsWith(dest) || dest.startsWith(state))
    throw new Error('Choose a public output directory separate from .sideband/.');
  return parsed.data;
}

async function existingConfig() {
  try {
    return validate(JSON.parse(await readFile(configPath, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (error instanceof SyntaxError) throw new Error(`Invalid JSON in ${configPath}.`);
    throw error;
  }
}

export async function settings() {
  const options = await existingConfig();
  if (!options)
    throw new Error(
      `Missing ${configPath}. Create it with source and output; do not reinitialize an existing identity.`,
    );
  return options;
}

async function wizard() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (label: string, fallback = '') =>
    (await rl.question(`◇ ${label}${fallback ? ` [${line(fallback)}]` : ''}: `)).trim() || fallback;
  try {
    const name = await ask('Station name', basename(process.cwd()) || 'My Blog');
    const url = await ask('Website URL (optional)');
    const kind = (await ask('Content source: 1 Markdown · 2 RSS/Atom', '1')).toLowerCase();
    const xml = ['2', 'rss', 'atom', 'xml'].includes(kind);
    if (!xml && !['1', 'markdown', 'md'].includes(kind)) throw new Error('Select 1 or 2.');
    const source = xml
      ? await ask('XML file or feed URL', './public/rss.xml')
      : await ask('Posts directory', defaults.source);
    const output = await ask('Output directory', defaults.output);
    return validate({ name, ...(url && { url }), source, output });
  } finally {
    rl.close();
  }
}

export async function setup(yes: boolean) {
  if (
    await lstat('.sideband').catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    })
  )
    throw new Error('Existing project. Nothing was overwritten. Use identity to inspect it.');
  const existing = await existingConfig();
  const options = existing ?? (interactive && !yes ? await wizard() : defaults);
  if (!existing) await writeFile(configPath, JSON.stringify(options, null, 2) + '\n', { flag: 'wx' });
  const grant = await initialize();
  console.log(`✓ ${existing ? 'Using' : 'Created'} ${configPath}`);
  return grant;
}

const iso = (time: number) => new Date(time).toISOString();

export async function publishProject() {
  const options = await settings();
  const { head, counts: c } = await broadcast(options);
  console.log(`📡 ${line(head.profile?.name ?? options.name ?? 'Sideband')} · event #${head.seq}`);
  console.log(`+ ${c.added} new   ~ ${c.amended} amended   = ${c.unchanged} unchanged   ◇ ${c.clues} clues`);
  console.log(`✓ Signed checkpoint refreshed until ${iso(head.expires)}`);
  console.log(`Ready to deploy: ${line(options.output)}/ (feed.json, head.json, events.json)`);
}

function difference(before: Story, after: Story) {
  const a = splitClue(before),
    b = splitClue(after);
  if (before.title !== after.title)
    console.log(`- Title: ${line(before.title)}\n+ Title: ${line(after.title)}`);
  if (before.image?.data !== after.image?.data)
    console.log(!before.image ? '+ Cover added' : !after.image ? '- Cover removed' : '~ Cover replaced');
  if (before.image?.alt !== after.image?.alt)
    console.log(`~ Image description: ${line(after.image?.alt ?? '')}`);
  if (JSON.stringify(a.details) !== JSON.stringify(b.details)) console.log('~ Clue changed');
  const changes = diffLines(a.body, b.body, { maxEditLength: 300 }) ?? [
    { removed: true, added: false, value: a.body },
    { removed: false, added: true, value: b.body },
  ];
  for (const part of changes) {
    if (part.added || part.removed)
      for (const text of part.value.replace(/\n$/, '').split('\n'))
        console.log(`${part.added ? '+' : '-'} ${line(text)}`);
  }
}

export async function rewind(file: string | undefined, diff: boolean) {
  const { log, files } = await history((await activeSigner()).pin);
  if (!log.length) throw new Error('No signed history yet. Run broadcast first.');
  const posts = replay(log).posts;
  const selected =
    file === undefined
      ? undefined
      : (files.get(file) ?? (/^#?\d+$/.test(file) ? Number(file.replace('#', '')) : undefined));
  if (file !== undefined && (!selected || !posts.has(selected)))
    throw new Error('Post not found. Run rewind to list post IDs.');
  const paths = new Map([...files].map(([name, id]) => [id, name]));
  for (const [seq, post] of posts) {
    if (selected !== undefined && seq !== selected) continue;
    const name = paths.get(seq);
    console.log(
      `#${seq} ${name && !name.startsWith('xml:') ? line(name) + ' · ' : ''}${line(post.story.title)} · ${post.versions.length} versions`,
    );
    let last: Story | undefined;
    for (const event of post.versions) {
      if (!('story' in event.payload)) continue;
      const story = event.payload.story;
      console.log(`  ${iso(event.time)} · ${event.payload.type} #${event.seq} · ${line(story.title)}`);
      if (diff && last) difference(last, story);
      else if (selected && !diff) console.log(splitClue(story).body.split('\n').map(line).join('\n'));
      last = story;
    }
  }
}

export async function projectHealth() {
  const key = await activeSigner();
  console.log(`✓ Publisher root: ${key.pin}`);
  if (process.platform !== 'win32') {
    for (const path of ['.sideband/secret', '.sideband/signer.json']) {
      if (path.endsWith('signer.json') && !key.grant) continue;
      const attr = await lstat(path).catch((e) => {
        if (key.grant && path.endsWith('secret') && e.code === 'ENOENT') return;
        throw e;
      });
      if (attr && (!attr.isFile() || attr.mode & 0o077))
        throw new Error(`Unsafe private key permissions: ${path}. Use a regular file with mode 600.`);
    }
    console.log('✓ Private key permissions');
  }
  const { log } = await history(key.pin);
  if (key.grant) {
    const days = Math.ceil((key.grant.expires - Date.now()) / 86400000);
    if (days <= 0 || Date.now() < key.grant.issued)
      throw new Error('Signing key is not current. Check the clock or rotate.');
    console.log(`✓ Authorized signer · expires in ${days} days`);
  } else console.log('Legacy direct signing');
  if (pendingRotation(key, log)) throw new Error('Staged rotation. Run broadcast to apply it.');
  const last = log.at(-1);
  if (!last) throw new Error('No signed history yet. Run broadcast first.');
  console.log(`✓ Private history · ${log.length} events`);
  return { pin: key.pin, seq: last.seq, hash: hash(last) };
}
