import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { activeSigner, delegatedSigner, pendingRotation, withLock, writeJSON } from '../publisher/state.js';
import { prepareBroadcast, writeFeed, type SidebandOptions } from '../publisher/publisher.js';
import { settings } from './project.js';
import { answer, success, type UI } from './ui.js';
import { checkContinuity, keyPath, localSnapshot, readState, seal, stateKey } from './automation-state.js';
import { workflow } from './workflow.js';
import { verifyFeed } from './reader.js';

const workflowPath = '.github/workflows/sideband.yml';
const day = 86_400_000;

async function stat(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
}

// The Pages uploader dereferences links. Never let a checkout redirect output,
// upload files outside public/, or read a private directory as a post source.
async function checkSite(path = 'public') {
  const info = await stat(path);
  if (!info) return;
  if (!info.isDirectory()) throw new Error('Expected a regular public/ directory.');
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (['.sideband', '.git', '.github'].includes(entry.name) || entry.isSymbolicLink())
      throw new Error('Remove private directories and symlinks from public/.');
    if (entry.isDirectory()) await checkSite(join(path, entry.name));
    else if (!entry.isFile()) throw new Error('Only regular files are allowed in public/.');
  }
}

async function inputs(setup = false): Promise<SidebandOptions> {
  if (!(await lstat('sideband.config.json')).isFile()) throw new Error('Use a regular sideband.config.json.');
  const config = await settings();
  if (resolve(config.output) !== resolve('public/sideband'))
    throw new Error('Automation requires output ./public/sideband.');
  const parts = config.source.replace(/^\.\//, '').replace(/\/$/, '').split('/');
  if (parts.some((s) => !s || s.startsWith('.') || /[:\\]/.test(s)))
    throw new Error('Automation requires a local source inside the repository.');
  let path = '.';
  for (const part of parts) {
    path = join(path, part);
    const info = await stat(path);
    if (!info && setup) break;
    if (!info || info.isSymbolicLink())
      throw new Error('Missing publication source or symlink in source path.');
  }
  await checkSite();
  return { ...config, output: 'public/sideband' };
}

function checkBranch(value: string) {
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value) ||
    value.includes('..') ||
    value.endsWith('.') ||
    value.split('/').some((s) => !s || s.startsWith('.') || s.endsWith('.lock')) ||
    value === 'sideband-state'
  )
    return 'Use a Git branch such as main or docs/site, not sideband-state.';
}

type Options = { branch?: string; deploy?: string; heartbeat?: boolean };
export async function automate(options: Options, ui?: UI) {
  ui?.intro('Sideband FM · Automatic Transmission');
  const deploy =
    options.deploy ??
    (ui
      ? answer(
          await ui.select({
            message: 'Deployment',
            options: [
              { value: 'pages', label: 'GitHub Pages', hint: 'Deploy the entire public/ directory' },
              { value: 'artifact', label: 'Existing pipeline', hint: 'Upload a sideband-site artifact only' },
            ],
          }),
        )
      : 'pages');
  const branch =
    options.branch ??
    (ui
      ? answer(
          await ui.text({
            message: 'Publishing branch',
            defaultValue: 'main',
            placeholder: 'main',
            validate: (s) => checkBranch(s || 'main'),
          }),
        )
      : 'main');
  const heartbeat =
    options.heartbeat ??
    (ui
      ? answer(
          await ui.confirm({
            message: 'Check daily for expiring checkpoints?',
            initialValue: true,
          }),
        )
      : true);
  if (deploy !== 'pages' && deploy !== 'artifact') throw new Error('Choose --deploy pages or artifact.');
  const invalid = checkBranch(branch);
  if (invalid) throw new Error(invalid);
  const version = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a release version.');
  await withLock(async () => {
    const signer = await activeSigner();
    if (!signer.grant) throw new Error('Automation requires a delegated signer. Rotate locally first.');
    if (!(await lstat('.sideband')).isDirectory() || !(await lstat('.sideband/signer.json')).isFile())
      throw new Error('Use regular Sideband state and signer files, not symlinks.');
    checkExpiry(signer.grant);
    const saved = (await stat('.sideband/history.json')) ? await localSnapshot(signer.pin) : undefined;
    pendingRotation(signer, saved?.log ?? []);
    const { output } = await inputs(true);
    // Do not seed an older local backup over newer or conflicting public files.
    for (const [file, expected] of [
      ['events.json', saved?.log],
      ['head.json', saved?.head],
      ['feed.json', signer.pin],
    ] as const) {
      const path = join(output, file);
      if (!(await stat(path))) continue;
      if (!saved) throw new Error('Missing private history for existing output. Restore your backup.');
      const actual = JSON.parse(await readFile(path, 'utf8'));
      if (!isDeepStrictEqual(file === 'feed.json' ? actual.pin : actual, expected))
        throw new Error('Output differs from private history. Check your latest backup before automating.');
    }
    if ((await stat(workflowPath)) || (await stat(keyPath)) || (await stat('.sideband/seed')))
      throw new Error('Automation files already exist. Nothing was overwritten.');
    for (const dir of ['.github', '.github/workflows']) {
      if (!(await stat(dir))) await mkdir(dir);
      if (!(await lstat(dir)).isDirectory()) throw new Error('Expected regular GitHub workflow directories.');
    }
    const key = randomBytes(32);
    const privateFile = { flag: 'wx', mode: 0o600 } as const;
    await writeFile(keyPath, key.toString('hex'), privateFile);
    await mkdir('.sideband/seed', { mode: 0o700 });
    await writeFile(
      '.sideband/seed/history.enc',
      seal(JSON.stringify(saved ?? null), key, signer.pin, ''),
      privateFile,
    );
    await writeFile(workflowPath, workflow(signer.pin, version, branch, deploy === 'pages', heartbeat), {
      flag: 'wx',
    });
  });
  success(ui, `Created ${workflowPath} · ${branch} · ${deploy}`);
  ui?.outro('Finish setup before pushing your workflow.');
  console.log(`Protect ${branch} and restrict the sideband-publisher environment to that branch. Back up .sideband/ privately.
Set these environment secrets (never upload .sideband/secret):
  gh secret set SIDEBAND_SIGNER --env sideband-publisher < .sideband/signer.json
  gh secret set SIDEBAND_STATE_KEY --env sideband-publisher < .sideband/state.key
Seed the separate state branch once, then block deletion and force pushes:
  git -C .sideband/seed init -b sideband-state
  git -C .sideband/seed add -- history.enc
  git -C .sideband/seed commit -m 'Initialize Sideband checkpoint'
  git -C .sideband/seed push "$(git remote get-url origin)" HEAD:refs/heads/sideband-state
${deploy === 'pages' ? 'Enable GitHub Pages → GitHub Actions. Only public/ will be deployed.' : 'Use the sideband-site artifact in your deployment pipeline.'}
Review and commit ${workflowPath}, sideband.config.json, posts and public site assets. Never commit .sideband/.`);
}

function checkExpiry(grant: { issued: number; expires: number }) {
  const now = Date.now();
  if (now < grant.issued || now >= grant.expires)
    throw new Error('Signing key is not current. Rotate it offline.');
  if (grant.expires - now <= 14 * day)
    console.warn(
      `::warning::Sideband signer expires ${new Date(grant.expires).toISOString()}. Restore the latest state and rotate offline.`,
    );
}

export async function restore() {
  await withLock(async () => {
    const { pin } = await activeSigner();
    const key = stateKey(await readFile(keyPath, 'utf8'));
    const { snapshot } = await readState('.', 'refs/remotes/origin/sideband-state', key, pin);
    if (!snapshot) throw new Error('No signed events on sideband-state yet.');
    if (await stat('.sideband/history.json')) checkContinuity(await localSnapshot(pin), snapshot);
    await writeJSON('.sideband/history.json', snapshot);
    console.log(`Restored verified history through event #${snapshot.head.seq}.`);
  });
}

// Only the generated workflow invokes this command, in a clean checkout next
// to the dedicated state checkout. Never fall back to a root or a local signer.
export async function ciBroadcast(pin: string) {
  const key = stateKey(process.env.SIDEBAND_STATE_KEY);
  const secret = process.env.SIDEBAND_SIGNER;
  if (!secret) throw new Error('Missing SIDEBAND_SIGNER.');
  const options = await inputs();
  const state = resolve('../state');
  if (!(await stat(state))?.isDirectory() || !(await stat(join(state, 'history.enc')))?.isFile())
    throw new Error('Missing or unsafe state checkout.');
  const { snapshot, tip } = await readState(state, 'HEAD', key, pin);
  let signer;
  try {
    signer = delegatedSigner(secret);
  } catch {
    // Never echo malformed JSON or validation details from a secret.
    throw new Error('Invalid delegated SIDEBAND_SIGNER.');
  }
  if (!signer.grant || signer.pin !== pin) throw new Error('Expected the pinned delegated signer.');
  checkExpiry(signer.grant);
  const result = await prepareBroadcast(options, signer, {
    log: snapshot?.log.slice() ?? [],
    files: new Map(snapshot?.files),
    head: snapshot?.head,
  });
  const { snapshot: next, counts } = result;
  if (snapshot) checkContinuity(snapshot, next);
  await mkdir(options.output, { recursive: true });
  await writeFeed(options.output, result);
  await verifyFeed(undefined, pin);
  if (next.head.signature !== snapshot?.head.signature) {
    await writeFile(join(state, 'history.enc'), seal(JSON.stringify(next), key, pin, tip));
  }
  console.log(`${counts.added} new, ${counts.amended} amended, ${counts.unchanged} unchanged.`);
}
