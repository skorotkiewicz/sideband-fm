import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import {
  authorizeSigner,
  createIdentity,
  hash,
  sync,
  useSigner,
  type FeedEvent,
  type Identity,
} from '../core/protocol.js';

const signerPath = '.sideband/signer.json';
const rootPath = '.sideband/secret';

export async function writeJSON(path: string, value: unknown) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(value), {
      flag: 'wx',
      mode: path.startsWith('.sideband/') ? 0o600 : 0o644,
    });
    await rename(tmp, path);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function history(pin: string) {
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

// Both the CLI and the build take this lock before reading any signing state.
export async function withLock<T>(fn: () => Promise<T>) {
  const lock = '.sideband/build.lock';
  await mkdir(lock);
  try {
    return await fn();
  } finally {
    await rmdir(lock);
  }
}

function decodeSecret(hex: unknown) {
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) throw new Error('Invalid Sideband secret');
  return Buffer.from(hex, 'hex');
}

async function readRoot(path: string) {
  return createIdentity(decodeSecret(await readFile(path, 'utf8')));
}

export function delegatedSigner(json: string) {
  const saved = JSON.parse(json);
  return useSigner(decodeSecret(saved.secret), saved.grant);
}

export async function activeSigner() {
  try {
    return delegatedSigner(await readFile(signerPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // Legacy projects keep signing as before until explicitly rotated.
    return readRoot(rootPath);
  }
}

async function issue(root: Identity, last?: FeedEvent) {
  const next = createIdentity();
  const grant = authorizeSigner(root, next.pin, last);
  await writeJSON(signerPath, { secret: Buffer.from(next.secret).toString('hex'), grant });
  return grant;
}

export async function initialize() {
  await mkdir('.sideband', { mode: 0o700 });
  await writeFile('.sideband/.gitignore', '*\n', { flag: 'wx' });
  const root = createIdentity();
  await writeFile(rootPath, Buffer.from(root.secret).toString('hex'), { mode: 0o600, flag: 'wx' });
  return issue(root);
}

export function rotate(path = rootPath) {
  return withLock(async () => {
    const root = await readRoot(path);
    // Re-verify the complete private checkpoint with the offline root before
    // authorizing the next key. The old online secret is not required.
    const { log } = await history(root.pin);
    const last = log.at(-1);
    if (!last) throw new Error('Publish your first post before rotating.');
    const grant = await issue(root, last);
    return grant;
  });
}

export function pendingRotation(key: Identity, log: FeedEvent[]) {
  const last = log.at(-1);
  if (key.grant?.signature === last?.grant?.signature) return false;
  if (!key.grant || key.grant.start !== log.length + 1 || key.grant.prev !== (last ? hash(last) : null))
    throw new Error('Signing key does not match local history. Restore the latest private backup.');
  return !!last;
}
