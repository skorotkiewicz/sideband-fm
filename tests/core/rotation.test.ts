import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  authorizeSigner,
  createIdentity,
  MAX_SIGNER_LIFETIME,
  publish,
  replay,
  signHead,
  sync,
  useSigner,
  verify,
  verifySignature,
  type FeedEvent,
  type Story,
} from '../../src/core/protocol';
import { bundle, openBundle } from '../../src/core/bundle';
import { integrityReason } from '../../src/reader/feed';

const story: Story = {
  title: 'First signal',
  summary: 'hi',
  body: 'hi',
  topic: 'Tech',
  minutes: 1,
  art: 0,
  clue: false,
};
const root = createIdentity();
function signer(last?: FeedEvent, issued = 1000, expires = 2000) {
  const key = createIdentity();
  return useSigner(key.secret, authorizeSigner(root, key.pin, last, issued, expires));
}
const a = signer();
const first = publish(a, undefined, { type: 'post', story }, 1001);
const b = signer(first, 2001, 3000);
const rotation = publish(b, first, { type: 'rotate' }, 2002);
const edit = publish(b, rotation, { type: 'amend', target: 1, story: { ...story, body: 'edited' } }, 2003);
const head = signHead(b, edit, 4000, { name: 'Publisher', url: 'https://example.com' });

test('root authorizes signing periods, not publisher changes or unapproved transitions', () => {
  expect(a.pin).toBe(root.pin);
  expect(a.grant!.key).not.toBe(root.pin);
  expect(() => authorizeSigner(a, createIdentity().pin, first)).toThrow('root');
  expect(() => authorizeSigner(root, a.grant!.key, first)).toThrow('fresh');
  expect(() => authorizeSigner(root, b.grant!.key, first, 1, MAX_SIGNER_LIFETIME + 2)).toThrow('grant');
  expect(() => useSigner(a.secret, b.grant)).toThrow('does not match');
  expect(() => verifySignature({ ...first, grant: { ...first.grant, expires: 9999 } })).toThrow('signature');
  expect(() => verifySignature({ ...first, grant: undefined })).toThrow('signature');
  expect(() => publish(a, first, { type: 'move', host: 'https://other.example' }, 1002)).toThrow('grant');
  expect(() => publish(a, first, { type: 'rotate' }, 1002)).toThrow('grant');
  expect(() => publish(b, first, { type: 'post', story }, 2002)).toThrow('grant');
  const fork = publish(a, undefined, { type: 'post', story }, 1002);
  expect(() => publish(b, fork, { type: 'rotate' }, 2002)).toThrow('grant');
  expect(() => verify(root.pin, rotation, fork)).toThrow('conflicting');
  expect(() => publish(root, edit, { type: 'post', story }, 2010)).toThrow('Unauthorized');
});

test('sync crosses expired historical grants, verifies profiles and preserves signed versions offline', async () => {
  const log = [first, rotation, edit];
  expect(head.expires).toBe(3000);
  const pull = async (after: number, n: number) => log.slice(after, after + n);
  expect(await sync(root.pin, [], head, pull, 2500)).toEqual(log);
  expect(await sync(root.pin, [first], head, pull, 2500)).toEqual(log);
  expect(await sync(root.pin, [], head, pull, 0)).toEqual(log);
  await expect(sync(root.pin, [], head, pull, 2000)).rejects.toThrow('grant');
  await expect(sync(root.pin, [], head, pull, 3000)).rejects.toThrow('Expired');
  await expect(
    sync(root.pin, [], { ...head, profile: { name: 'Not the publisher' } }, pull, 2500),
  ).rejects.toThrow('signature');
  await expect(sync(root.pin, [], { ...head, expires: 3001 }, pull, 2500)).rejects.toThrow('grant');
  expect(() => publish(a, first, { type: 'post', story }, 2000)).toThrow('validity');
  const post = replay(log).posts.get(1)!;
  expect(post.versions).toEqual([first, edit]);
  expect(openBundle(bundle([post]))[0]).toMatchObject({ pin: root.pin, body: 'edited' });
});

test('a retired but unexpired key cannot extend or refresh the new history', async () => {
  const current = signer(first, 1100, 1900);
  const boundary = publish(current, first, { type: 'rotate' }, 1101);
  expect(() => publish(a, boundary, { type: 'post', story }, 1200)).toThrow('Unauthorized');
  expect(() => signHead(a, boundary, 1800)).toThrow('Wrong publisher');
  const other = publish(a, first, { type: 'post', story }, 1101);
  const extra = publish(a, other, { type: 'post', story }, 1102);
  const retained = [first, boundary];
  await expect(
    sync(
      root.pin,
      retained,
      signHead(a, extra, 1800),
      async () => {
        throw Error('unexpected pull');
      },
      1300,
    ),
  ).rejects.toThrow('Unauthorized');
  expect(retained).toEqual([first, boundary]);
  expect(() => openBundle(bundle([{ versions: [other] }]), () => retained)).toThrow('Conflicting');
  expect(() => openBundle(bundle([{ versions: [extra] }]), () => retained)).toThrow('Unauthorized');
  expect(openBundle(bundle([{ versions: [first] }]), () => retained)).toHaveLength(1);
  expect(integrityReason(new Error('Unauthorized signing key change'))).toContain('not authorized');
});

for (const legacy of [false, true])
  test(`CLI: ${legacy ? 'migrate original root-signed feed' : 'separate offline root at init'}, rotate without edits, then amend`, async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'sideband-rotation-'));
    const path = (p: string) => join(cwd, p);
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, ...args], { cwd });
    const cli = (...args: string[]) => run(join(import.meta.dir, '../../src/bin.ts'), ...args);
    const build = () => run('build.ts');
    const json = async (p: string) => JSON.parse(await readFile(path(p), 'utf8'));
    try {
      if (legacy) {
        await mkdir(path('.sideband'));
        await writeFile(path('.sideband/secret'), Buffer.from(root.secret).toString('hex'));
      } else expect(cli('init').exitCode).toBe(0);
      const secret = await readFile(path('.sideband/secret'), 'utf8');
      const pin = createIdentity(Buffer.from(secret, 'hex')).pin;
      const identity = cli('identity');
      expect(identity.stdout.toString()).toContain(pin);
      expect(identity.stdout.toString()).not.toContain(secret);
      if (!legacy) await rename(path('.sideband/secret'), path('offline'));
      await mkdir(path('posts'));
      await writeFile(path('posts/one.md'), 'hi');
      await writeFile(
        path('build.ts'),
        `import {sideband} from ${JSON.stringify(join(import.meta.dir, '../../src/main.ts'))};await sideband({source:'posts',output:'public',name:'Example',url:'https://example.com'});`,
      );
      expect(build().exitCode).toBe(0);
      const start = await json('public/events.json');
      expect(start.length).toBe(1);
      expect(!!start[0].grant).toBe(!legacy);
      if (legacy) await rename(path('.sideband/secret'), path('offline'));
      await writeFile(path('wrong'), Buffer.from(createIdentity().secret).toString('hex'));
      expect(cli('rotate', '--root', 'wrong').exitCode).not.toBe(0);
      expect(cli('rotate', '--root', 'offline').exitCode).toBe(0);
      const signing = await json('.sideband/signer.json');
      expect((await stat(path('.sideband/signer.json'))).mode & 0o777).toBe(0o600);
      expect(signing.grant.key).not.toBe(start[0].grant?.key);
      expect(signing.grant.feed).toBe(pin);
      expect(build().exitCode).toBe(0);
      expect((await json('public/events.json'))[1].payload.type).toBe('rotate');
      expect(build().exitCode).toBe(0);
      expect((await json('public/head.json')).seq).toBe(2);
      await writeFile(path('posts/one.md'), 'hi again');
      expect(build().exitCode).toBe(0);
      const events = await json('public/events.json');
      const head = await json('public/head.json');
      const manifest = await json('public/feed.json');
      expect(events[0]).toEqual(start[0]);
      expect(head.profile.name).toBe('Example');
      expect(manifest.pin).toBe(pin);
      expect(head.seq).toBe(3);
      for (const key of [secret, signing.secret])
        expect(JSON.stringify({ manifest, head, events })).not.toContain(key);
      const updated = await sync(pin, start, head, async (i, n) => events.slice(i, i + n));
      expect(replay(updated).posts.get(1)?.story.body).toBe('hi again');
      await writeFile(path('.sideband/signer.json'), '{}');
      expect(build().exitCode).not.toBe(0);
      expect(await json('public/head.json')).toEqual(head);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
