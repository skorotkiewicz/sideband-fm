import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { hash, sync, type Head, type FeedEvent } from '../core/protocol.js';

// Only this authenticated snapshot goes to Git. In particular it never contains
// the signer, the root secret or the snapshot key. Bind it to the preceding Git
// commit so committing a copy of an earlier ciphertext is not a valid restore.
const git = promisify(execFile);
const aad = (pin: string, parent: string) => Buffer.from(`sideband:automation:v1:${pin}:${parent}`);
export const keyPath = '.sideband/state.key';

export function stateKey(value?: string) {
  if (!value || !/^[a-f0-9]{64}$/.test(value.trim()))
    throw new Error('Missing or invalid Sideband state key.');
  return Buffer.from(value.trim(), 'hex');
}

export function seal(history: string, key: Buffer, pin: string, parent: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad(pin, parent));
  const data = Buffer.concat([cipher.update(history, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64');
}

export type Snapshot = { head: Head; log: FeedEvent[]; files: [string, number][] };

// Never accept a missing checkpoint as a new station. A null snapshot is only
// allowed in the explicitly prepared, authenticated seed of a fresh publisher.
export async function verifySnapshot(raw: string, pin: string): Promise<Snapshot> {
  const saved = JSON.parse(raw);
  const log = await sync(pin, [], saved.head, async (i, n) => saved.log.slice(i, i + n), 0);
  const files = new Map<string, number>(saved.files);
  if (
    log.length !== saved.log.length ||
    !Array.isArray(saved.files) ||
    files.size !== saved.files.length ||
    new Set(files.values()).size !== files.size ||
    files.size !== log.filter((e) => e.payload.type === 'post').length ||
    [...files].some(
      ([file, seq]) =>
        typeof file !== 'string' || !Number.isSafeInteger(seq) || log[seq - 1]?.payload.type !== 'post',
    )
  )
    throw new Error('Invalid private history or post mapping.');
  return { head: saved.head, log, files: [...files] };
}

export async function readState(cwd: string, ref: string, key: Buffer, pin: string) {
  const run = async (...args: string[]) =>
    (
      await git('git', ['--no-replace-objects', ...args], {
        cwd,
        maxBuffer: 8_000_000,
        env: { ...process.env, SIDEBAND_SIGNER: '', SIDEBAND_STATE_KEY: '' },
      })
    ).stdout;
  const tip = (await run('rev-parse', '--verify', `${ref}^{commit}`)).trim();
  // Read the real parent even when checkout is shallow. Reject merges rather
  // than guessing which of two publishing histories to continue.
  const headers = (await run('cat-file', 'commit', tip)).split('\n\n', 1)[0]!;
  const parents = [...headers.matchAll(/^parent ([0-9a-f]+)$/gm)];
  const parent = parents[0]?.[1] ?? '';
  const data = Buffer.from(await run('show', `${tip}:history.enc`), 'base64');
  let raw: string;
  try {
    if (parents.length > 1 || data.length <= 28) throw new Error();
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    cipher.setAAD(aad(pin, parent));
    cipher.setAuthTag(data.subarray(12, 28));
    raw = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
  } catch {
    throw new Error('State authentication failed. Check the key, publisher and sideband-state history.');
  }
  const snapshot = raw === 'null' && !parent ? undefined : await verifySnapshot(raw, pin);
  return { tip, snapshot };
}

export async function localSnapshot(pin: string) {
  return verifySnapshot(await readFile('.sideband/history.json', 'utf8'), pin);
}

export function checkContinuity(previous: Snapshot, next: Snapshot) {
  if (
    next.log.length < previous.log.length ||
    hash(next.log[previous.log.length - 1]!) !== previous.head.hash
  )
    throw new Error('Rollback or conflicting Sideband history.');
  if (previous.head.seq === next.head.seq && next.head.expires < previous.head.expires)
    throw new Error('Rollback of the signed checkpoint.');
  const files = new Map(next.files);
  if (previous.files.some(([file, seq]) => files.get(file) !== seq)) throw new Error('Post mapping changed.');
}
