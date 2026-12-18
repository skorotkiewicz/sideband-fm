import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';

// v1 signs a closed subset of JSON: ASCII field names, strings and safe integers.
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const signature = z.string().regex(/^[0-9a-f]{128}$/);
const seq = z.int().positive();
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => s.isWellFormed());
// A small inline cover is authenticated with the rest of the story. No URLs or SVG.
export const MAX_COVER_BYTES = 192 * 1024;
const image = z.strictObject({
  type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  alt: z
    .string()
    .max(300)
    .refine((s) => s.isWellFormed()),
  data: z
    .string()
    .min(1)
    .max((MAX_COVER_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const story = z.strictObject({
  title: text(200),
  summary: text(400),
  body: text(12000),
  topic: z.enum(['Culture', 'Nature', 'Design', 'Tech']),
  minutes: seq.max(60),
  art: z.int().min(0).max(11),
  image: image.optional(),
  clue: z.boolean(),
});
const payload = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('post'), story }),
  z.strictObject({ type: z.literal('amend'), target: seq, story }),
  z.strictObject({ type: z.literal('retract'), target: seq }),
  z.strictObject({ type: z.literal('move'), host: z.url({ protocol: /^https$/ }).max(512) }),
]);
const cursor = { feed: hex, seq, hash: hex };
const headSchema = z.strictObject({ ...cursor, expires: seq, signature });
const eventSchema = z.strictObject({
  feed: hex,
  seq,
  prev: hex.nullable(),
  time: seq,
  payload,
  signature,
});
export type Story = z.infer<typeof story>;
export type Payload = z.infer<typeof payload>;
export type FeedEvent = z.infer<typeof eventSchema>;
export type Head = z.infer<typeof headSchema>;
export type Identity = ReturnType<typeof createIdentity>;
export const MAX_BATCH = 128;
export const createIdentity = (secret = ed25519.keygen().secretKey) => ({
  secret,
  pin: bytesToHex(ed25519.getPublicKey(secret)),
});

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + fields.map(([k, v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
}
const encode = (domain: string, value: unknown) =>
  new TextEncoder().encode(`sideband:v1:${domain}\0${canonical(value)}`);
export const hash = (event: FeedEvent) => bytesToHex(sha256(encode('link', event)));

function checkSignature(domain: string, pin: string, signed: Head | FeedEvent) {
  const { signature, ...data } = signed;
  if (
    pin !== data.feed ||
    !ed25519.verify(hexToBytes(signature), encode(domain, data), hexToBytes(pin), { zip215: false })
  )
    throw new Error('Untrusted key or invalid signature');
}

export function publish(
  key: Identity,
  last: FeedEvent | undefined,
  payload: Payload,
  time = Date.now(),
): FeedEvent {
  if (last && last.feed !== key.pin) throw new Error('Wrong publisher');
  const data = eventSchema.omit({ signature: true }).parse({
    feed: key.pin,
    seq: (last?.seq ?? 0) + 1,
    prev: last ? hash(last) : null,
    time,
    payload,
  });
  return { ...data, signature: bytesToHex(ed25519.sign(encode('event', data), key.secret)) };
}

export function signHead(key: Identity, last: FeedEvent, expires = Date.now() + 3_600_000): Head {
  if (last.feed !== key.pin) throw new Error('Wrong publisher');
  const data = { feed: key.pin, seq: last.seq, hash: hash(last), expires };
  return { ...data, signature: bytesToHex(ed25519.sign(encode('head', data), key.secret)) };
}

// Standalone proof of authorship only; use verify() to enforce continuity and trust.
export function verifySignature(value: unknown): FeedEvent {
  const event = eventSchema.parse(value);
  checkSignature('event', event.feed, event);
  return event;
}

export function verify(pin: string, value: unknown, last?: FeedEvent): FeedEvent {
  const event = verifySignature(value);
  if (pin !== event.feed) throw new Error('Untrusted key');
  if (
    event.seq !== (last?.seq ?? 0) + 1 ||
    event.prev !== (last ? hash(last) : null) ||
    (last && last.feed !== pin)
  )
    throw new Error('Gap or conflicting history');
  return event;
}

// Only pass verified events. A retraction is final, even if a later edit arrives.
export function replay(events: readonly FeedEvent[]) {
  const posts = new Map<number, { story: Story; versions: FeedEvent[] }>();
  let host: string | undefined;
  for (const event of events) {
    const p = event.payload;
    switch (p.type) {
      case 'post':
        posts.set(event.seq, { story: p.story, versions: [event] });
        break;
      case 'amend': {
        const post = posts.get(p.target);
        if (post) {
          post.story = p.story;
          post.versions.push(event);
        }
        break;
      }
      case 'retract':
        posts.delete(p.target);
        break;
      case 'move':
        host = p.host;
        break;
    }
  }
  return { posts, host };
}

// A caller commits the returned log as one value. Never mutate the verified prefix.
export async function sync(
  pin: string,
  log: readonly FeedEvent[],
  head: unknown,
  pull: (after: number, limit: number) => Promise<unknown>,
  now = Date.now(),
) {
  const target = headSchema.parse(head);
  checkSignature('head', pin, target);
  if (target.expires <= now) throw new Error('Expired head');
  if (target.seq < log.length) throw new Error('Rollback');
  let last = log.at(-1);
  const suffix: FeedEvent[] = [];
  while (log.length + suffix.length < target.seq) {
    const after = log.length + suffix.length;
    const count = Math.min(MAX_BATCH, target.seq - after);
    const batch = await pull(after, count);
    if (!Array.isArray(batch) || batch.length !== count) throw new Error('Wrong batch size');
    for (const raw of batch) {
      last = verify(pin, raw, last);
      suffix.push(last);
    }
  }
  if (!last || hash(last) !== target.hash) throw new Error('Conflicting head');
  return log.concat(suffix);
}
