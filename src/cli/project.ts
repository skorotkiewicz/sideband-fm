import { answer, line, success, type UI } from './ui.js';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve, sep } from 'node:path';
import { diffLines } from 'diff';
import { z } from 'zod';
import { splitClue } from '../core/clue.js';
import { hash, replay, type Story } from '../core/protocol.js';
import { broadcast, type SidebandOptions } from '../publisher/publisher.js';
import { activeSigner, history, initialize, pendingRotation } from '../publisher/state.js';

const configPath = 'sideband.config.json';
const defaults = { source: './posts', output: './public/sideband' };
const field = z.string().trim().min(1);
const noCredentials = (value: string) => {
  const u = URL.parse(value);
  return !u?.username && !u?.password;
};
function separateOutput(output: string) {
  const dest = resolve(output) + sep;
  const state = resolve('.sideband') + sep;
  return !state.startsWith(dest) && !dest.startsWith(state);
}
const config = z.strictObject({
  name: field.max(80).optional(),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .refine(noCredentials)
    .optional(),
  source: field.refine(noCredentials, 'Remove URL credentials.'),
  output: field.refine(separateOutput, 'Choose a public output directory separate from .sideband/.'),
});

function validate(input: unknown): SidebandOptions {
  const parsed = config.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`Invalid ${configPath} (${issue.path.join('.') || 'fields'}): ${issue.message}`);
  }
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

async function wizard(ui: UI) {
  const ask = async (message: string, schema: z.ZodType, fallback = '') => {
    const value = answer(
      await ui.text({
        message,
        placeholder: fallback || 'Leave blank to skip',
        defaultValue: fallback,
        validate: (input) => {
          const result = schema.safeParse(input?.trim() || fallback || undefined);
          if (!result.success) return result.error.issues[0]!.message;
        },
      }),
    );
    return value.trim() || fallback;
  };
  const name = await ask(
    'Station name',
    config.shape.name,
    line(basename(process.cwd())).slice(0, 80).trim() || 'My Blog',
  );
  const url = await ask('Website URL (optional)', config.shape.url);
  const kind = answer(
    await ui.select({
      message: 'Content source',
      options: [
        { value: 'md', label: 'Markdown', hint: 'Local posts' },
        { value: 'rss', label: 'RSS', hint: 'XML file or feed URL' },
        { value: 'atom', label: 'Atom', hint: 'XML file or feed URL' },
      ],
    }),
  );
  const source =
    kind === 'md'
      ? await ask('Posts directory', config.shape.source, defaults.source)
      : await ask('XML file or feed URL', config.shape.source, `./public/${kind}.xml`);
  const output = await ask('Output directory', config.shape.output, defaults.output);
  return validate({ name, ...(url && { url }), source, output });
}

export async function setup(ui?: UI) {
  if (
    await lstat('.sideband').catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    })
  )
    throw new Error('Existing project. Nothing was overwritten. Use identity to inspect it.');
  const existing = await existingConfig();
  const options = existing ?? (ui ? await wizard(ui) : defaults);
  if (!existing) await writeFile(configPath, JSON.stringify(options, null, 2) + '\n', { flag: 'wx' });
  const grant = await initialize();
  success(ui, `${existing ? 'Using' : 'Created'} ${configPath}`);
  return grant;
}

const iso = (time: number) => new Date(time).toISOString();

export async function publishProject(ui?: UI) {
  const options = await settings();
  ui?.intro('Sideband FM · Broadcast');
  const progress = ui?.spinner();
  progress?.start('Reading posts and signing changes');
  const { head, counts: c } = await broadcast(options).catch((error) => {
    progress?.error('Broadcast failed');
    throw error;
  });
  progress?.stop('Signed checkpoint refreshed');
  const station = `${line(head.profile?.name ?? options.name ?? 'Sideband')} · event #${head.seq}`;
  const totals = `+ ${c.added} new   ~ ${c.amended} amended   = ${c.unchanged} unchanged   ◇ ${c.clues} clues`;
  const deploy = `Ready to deploy: ${line(options.output)}/ (feed.json, head.json, events.json)`;
  if (ui) {
    ui.note(`${totals}\nValid until ${iso(head.expires)}`, station);
    ui.outro(deploy);
  } else {
    console.log(`📡 ${station}`);
    console.log(totals);
    console.log(`✓ Signed checkpoint refreshed until ${iso(head.expires)}`);
    console.log(deploy);
  }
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

export async function rewind(file: string | undefined, diff: boolean, ui?: UI) {
  const { log, files } = await history((await activeSigner()).pin);
  if (!log.length) throw new Error('No signed history yet. Run broadcast first.');
  const posts = replay(log).posts;
  let selected =
    file === undefined
      ? undefined
      : (files.get(file) ?? (/^#?\d+$/.test(file) ? Number(file.replace('#', '')) : undefined));
  if (file !== undefined && (!selected || !posts.has(selected)))
    throw new Error('Post not found. Run rewind to list post IDs.');
  const paths = new Map([...files].map(([name, id]) => [id, name]));
  let revision: number | undefined;
  if (ui && posts.size) {
    ui.intro('Sideband FM · Rewind');
    selected =
      answer(
        await ui.select({
          message: 'Choose a post',
          maxItems: 8,
          options: [
            ...Array.from(posts, ([seq, post]) => ({
              value: seq,
              label: `#${seq} ${line(post.story.title)}`,
              hint: `${post.versions.length} versions`,
            })),
            { value: 0, label: 'All posts' },
          ],
        }),
      ) || undefined;
    if (selected) {
      const versions = posts.get(selected)!.versions;
      if (versions.length > 1) {
        revision =
          answer(
            await ui.select({
              message: diff ? 'Compare a revision with its predecessor' : 'Choose a revision',
              maxItems: 8,
              options: [
                ...versions
                  .map((event, i) => ({
                    value: event.seq,
                    label: `v${i + 1} · ${iso(event.time)}`,
                    hint: `event #${event.seq}`,
                  }))
                  .slice(diff ? 1 : 0)
                  .reverse(),
                { value: 0, label: 'All revisions' },
              ],
            }),
          ) || undefined;
      }
    }
    ui.outro('Verified publication history');
  }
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
      if (revision && revision !== event.seq) {
        last = story;
        continue;
      }
      console.log(`  ${iso(event.time)} · ${event.payload.type} #${event.seq} · ${line(story.title)}`);
      if (diff && last) difference(last, story);
      else if (selected && !diff) console.log(splitClue(story).body.split('\n').map(line).join('\n'));
      last = story;
    }
  }
}

export async function projectHealth(ui?: UI) {
  const key = await activeSigner();
  success(ui, `Publisher root: ${key.pin}`);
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
    success(ui, 'Private key permissions');
  }
  const { log } = await history(key.pin);
  if (key.grant) {
    const days = Math.ceil((key.grant.expires - Date.now()) / 86400000);
    if (days <= 0 || Date.now() < key.grant.issued)
      throw new Error('Signing key is not current. Check the clock or rotate.');
    success(ui, `Authorized signer · expires in ${days} days`);
  } else console.log('Legacy direct signing');
  if (pendingRotation(key, log)) throw new Error('Staged rotation. Run broadcast to apply it.');
  const last = log.at(-1);
  if (!last) throw new Error('No signed history yet. Run broadcast first.');
  success(ui, `Private history · ${log.length} events`);
  return { pin: key.pin, seq: last.seq, hash: hash(last) };
}
