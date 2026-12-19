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
  z.strictObject({ type: z.literal('rotate') }),
  z.strictObject({ type: z.literal('move'), host: z.url({ protocol: /^https$/ }).max(512) }),
]);
// A root authorizes one signer at one exact boundary of its published log.
// A grant travels with each proof, including standalone offline revisions.
export const MAX_SIGNER_LIFETIME = 90 * 86400_000;
const grantData = z.strictObject({
  feed: hex,
  key: hex,
  start: seq,
  prev: hex.nullable(),
  issued: seq,
  expires: seq,
});
const grantSchema = grantData.extend({ signature });
export type Grant = z.infer<typeof grantSchema>;
const profileSchema = z.strictObject({
  name: text(80),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional(),
});
export type Profile = z.infer<typeof profileSchema>;
const cursor = { feed: hex, seq, hash: hex };
const headSchema = z.strictObject({
  ...cursor,
  expires: seq,
  grant: grantSchema.optional(),
  profile: profileSchema.optional(),
  signature,
});
const eventSchema = z.strictObject({
  feed: hex,
  seq,
  prev: hex.nullable(),
  time: seq,
  payload,
  grant: grantSchema.optional(),
  signature,
});
export type Story = z.infer<typeof story>;
export type Payload = z.infer<typeof payload>;
export type FeedEvent = z.infer<typeof eventSchema>;
export type Head = z.infer<typeof headSchema>;
export type Identity = { secret: Uint8Array; pin: string; grant?: Grant };
export const MAX_BATCH = 128;
export const createIdentity = (secret: Uint8Array = ed25519.keygen().secretKey): Identity => ({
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

function checkSignature(domain: string, key: string, signed: Grant | Head | FeedEvent) {
  const { signature, ...data } = signed;
  if (!ed25519.verify(hexToBytes(signature), encode(domain, data), hexToBytes(key), { zip215: false }))
    throw new Error('Untrusted key or invalid signature');
}

function checkGrant(grant: Grant, pin: string) {
  if (
    grant.feed !== pin ||
    grant.key === pin ||
    grant.expires <= grant.issued ||
    grant.expires - grant.issued > MAX_SIGNER_LIFETIME ||
    (grant.start === 1) !== (grant.prev === null)
  )
    throw new Error('Invalid signing grant');
  checkSignature('grant', pin, grant);
}

/** Run with the offline root and a previously verified tip, never the online signer. */
export function authorizeSigner(
  root: Identity,
  publicKey: string,
  last?: FeedEvent,
  issued = Date.now(),
  expires = issued + MAX_SIGNER_LIFETIME,
): Grant {
  if (root.grant || (last && last.feed !== root.pin) || last?.grant?.key === publicKey)
    throw new Error('A fresh signing key and the publisher root are required');
  const data = grantData.parse({
    feed: root.pin,
    key: publicKey,
    start: (last?.seq ?? 0) + 1,
    prev: last ? hash(last) : null,
    issued,
    expires,
  });
  const grant = { ...data, signature: bytesToHex(ed25519.sign(encode('grant', data), root.secret)) };
  checkGrant(grant, root.pin);
  return grant;
}

/** Bind a publishing secret to its root-signed public authorization. */
export function useSigner(secret: Uint8Array, value: unknown): Identity {
  const grant = grantSchema.parse(value);
  checkGrant(grant, grant.feed);
  if (createIdentity(secret).pin !== grant.key) throw new Error('Signing key does not match grant');
  return { pin: grant.feed, secret, grant };
}

function checkEventGrant(event: Omit<FeedEvent, 'signature'>) {
  const { grant, seq, prev, time, payload } = event;
  if (!grant) {
    if (payload.type === 'rotate') throw new Error('Invalid signing grant');
    return;
  }
  checkGrant(grant, event.feed);
  if (time < grant.issued || time >= grant.expires)
    throw new Error('Signing key outside its validity period');
  if (
    seq < grant.start ||
    (seq === grant.start && prev !== grant.prev) ||
    payload.type === 'move' ||
    (payload.type === 'rotate') !== (seq === grant.start && seq > 1)
  )
    throw new Error('Invalid signing grant');
}

function checkTransition(event: Omit<FeedEvent, 'signature'>, last?: FeedEvent) {
  if (!last || event.grant?.signature === last.grant?.signature) return;
  // Even a still-unexpired retired key cannot extend a chain past a rotation.
  if (
    event.payload.type !== 'rotate' ||
    event.grant?.start !== event.seq ||
    event.grant.key === last.grant?.key
  )
    throw new Error('Unauthorized signing key change');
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
    ...(key.grant && { grant: key.grant }),
  });
  checkEventGrant(data);
  checkTransition(data, last);
  return { ...data, signature: bytesToHex(ed25519.sign(encode('event', data), key.secret)) };
}

export function signHead(
  key: Identity,
  last: FeedEvent,
  expires = Date.now() + 3_600_000,
  profile?: Profile,
): Head {
  if (last.feed !== key.pin || key.grant?.signature !== last.grant?.signature)
    throw new Error('Wrong publisher');
  if (key.grant) {
    checkGrant(key.grant, key.pin);
    expires = Math.min(expires, key.grant.expires);
    if (expires <= key.grant.issued) throw new Error('Invalid signing grant');
  }
  const data = {
    feed: key.pin,
    seq: last.seq,
    hash: hash(last),
    expires,
    ...(key.grant && { grant: key.grant }),
    ...(profile && { profile: profileSchema.parse(profile) }),
  };
  return { ...data, signature: bytesToHex(ed25519.sign(encode('head', data), key.secret)) };
}

// Standalone proof of authorship only; use verify() to enforce continuity and trust.
export function verifySignature(value: unknown): FeedEvent {
  const event = eventSchema.parse(value);
  checkEventGrant(event);
  checkSignature('event', event.grant?.key ?? event.feed, event);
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
  checkTransition(event, last);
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
  if (target.feed !== pin) throw new Error('Untrusted key');
  const grant = target.grant;
  if (grant) {
    checkGrant(grant, pin);
    if (
      grant.start > target.seq ||
      target.expires > grant.expires ||
      target.expires <= grant.issued ||
      (now !== 0 && grant.issued > now)
    )
      throw new Error('Invalid signing grant');
  }
  checkSignature('head', grant?.key ?? pin, target);
  if (target.expires <= now) throw new Error('Expired head');
  if (target.seq < log.length) throw new Error('Rollback');
  let last = log.at(-1);
  if (last && grant?.signature !== last.grant?.signature && (!grant || grant.start <= last.seq))
    throw new Error('Unauthorized signing key change');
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
  if (last.grant?.signature !== grant?.signature) throw new Error('Unauthorized signing key change');
  return log.concat(suffix);
}
