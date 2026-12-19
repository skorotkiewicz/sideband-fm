import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync, verify } from '../../src/core/protocol';

test('sideband-fm init and publisher share an identity across clean builds', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sideband-blog-'));
  const init = () => Bun.spawnSync([process.execPath, join(import.meta.dir, '../../src/bin.ts'), 'init'], { cwd });
  const build = () => Bun.spawnSync([process.execPath, 'build.ts'], { cwd });
  const json = async (path: string) => JSON.parse(await readFile(join(cwd, path), 'utf8'));
  try {
    expect(init().exitCode).toBe(0);
    const secret = await readFile(join(cwd, '.sideband/secret'), 'utf8');
    expect(init().exitCode).toBe(1);
    expect(await readFile(join(cwd, '.sideband/secret'), 'utf8')).toBe(secret);
    await mkdir(join(cwd, 'posts'));
    await writeFile(
      join(cwd, 'build.ts'),
      `
      import { sideband } from ${JSON.stringify(join(import.meta.dir, '../../src/main.ts'))};
      await sideband({ source: './posts', output: './public' });
    `,
    );
    const file = join(cwd, 'posts/example.md');
    await writeFile(file, '# First post\n\nHello');
    expect(build().exitCode).toBe(0);
    const first = await json('public/head.json');
    await rm(join(cwd, 'public'), { recursive: true });
    expect(build().exitCode).toBe(0);
    expect((await json('public/head.json')).hash).toBe(first.hash);
    await writeFile(file, '# First post\n\nUpdated');
    expect(build().exitCode).toBe(0);
    const head = await json('public/head.json');
    const events = await sync(first.feed, [], head, async () => json('public/events.json'));
    expect(events.length).toBe(2);
    expect(events[1]!.payload).toMatchObject({ type: 'amend', target: 1 });
    expect(JSON.stringify(events)).not.toContain(secret);

    const cover = join(cwd, 'posts/cover.png');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    );
    await writeFile(cover, png);
    await writeFile(file, '![A sunset](cover.png)\n\nhi');
    expect(build().exitCode).toBe(0);
    const withCover = (await json('public/events.json'))[2];
    expect(verify(first.feed, withCover, events[1]).payload).toMatchObject({
      type: 'amend',
      target: 1,
      story: {
        body: 'hi',
        summary: 'hi',
        image: { type: 'image/png', alt: 'A sunset', data: png.toString('base64') },
      },
    });
    withCover.payload.story.image.data = 'AAAA';
    expect(() => verify(first.feed, withCover, events[1])).toThrow('signature');
    expect(build().exitCode).toBe(0);
    expect((await json('public/head.json')).seq).toBe(3);
    await writeFile(
      cover,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    expect(build().exitCode).toBe(0);
    expect((await json('public/head.json')).seq).toBe(4);
    await writeFile(file, '![Oops](../cover.png)\n\nhi');
    expect(build().exitCode).not.toBe(0);
    expect((await json('public/head.json')).seq).toBe(4);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('imports local RSS and remote Atom as signed, attributed copies and preserves history on failure', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sideband-import-'));
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      requests++;
      if (new URL(req.url).pathname === '/redirect')
        return new Response('', { status: 302, headers: { Location: '/feed' } });
      return new Response(
        '<feed xmlns="http://www.w3.org/2005/Atom"><title>Remote</title><entry><id>id1</id><title>Remote note</title><link href="/note"/><content>From Atom</content></entry></feed>',
      );
    },
  });
  const build = async (source: string) => {
    const proc = Bun.spawn([process.execPath, 'build.ts', source], { cwd, stderr: 'pipe' });
    return await proc.exited;
  };
  const json = async (filename: string) => JSON.parse(await readFile(join(cwd, 'public', filename), 'utf8'));
  try {
    expect(Bun.spawnSync([process.execPath, join(import.meta.dir, '../../src/bin.ts'), 'init'], { cwd }).exitCode).toBe(
      0,
    );
    await writeFile(
      join(cwd, 'build.ts'),
      `import { sideband } from ${JSON.stringify(join(import.meta.dir, '../../src/main.ts'))};await sideband({source:process.argv[2],output:'./public'});`,
    );
    const rss = (title: string) =>
      writeFile(
        join(cwd, 'rss.xml'),
        `<rss version="2.0"><channel><title>Original</title><item><guid>id1</guid><title>${title}</title><link>https://blog.example/post</link><description>Text</description></item></channel></rss>`,
      );
    await rss('Post');
    expect(await build('rss.xml')).toBe(0);
    const first = await json('head.json');
    expect((await json('feed.json')).name).toBe('Original');
    expect(await build('rss.xml')).toBe(0);
    expect((await json('head.json')).hash).toBe(first.hash);
    await rss('New title');
    expect(await build('rss.xml')).toBe(0);
    expect(await build(server.url.href)).toBe(0);
    const head = await json('head.json');
    const events = await sync(first.feed, [], head, async () => json('events.json'));
    expect(events.length).toBe(3);
    expect(events[0]!.payload).toMatchObject({
      type: 'post',
      story: {
        body: expect.stringContaining('Imported from Original (unsigned RSS) · https://blog.example/post'),
      },
    });
    expect(events[1]!.payload).toMatchObject({ type: 'amend', target: 1, story: { title: 'New title' } });
    expect(events[2]!.payload).toMatchObject({
      type: 'post',
      story: { body: expect.stringContaining('unsigned Atom') },
    });
    expect(await build(new URL('/redirect', server.url).href)).not.toBe(0);
    expect(requests).toBe(2);
    await writeFile(join(cwd, 'rss.xml'), '<broken>');
    expect(await build('rss.xml')).not.toBe(0);
    expect(await build('http://example.org/rss.xml')).not.toBe(0);
    expect((await json('head.json')).hash).toBe(head.hash);
  } finally {
    server.stop(true);
    await rm(cwd, { recursive: true, force: true });
  }
});

test('publishes Markdown clues, signs the reward, preserves ordinary posts and rejects invalid settings', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sideband-clue-'));
  const run = (file: string) => Bun.spawnSync([process.execPath, file, 'init'], { cwd });
  const read = async () => JSON.parse(await readFile(join(cwd, 'public/events.json'), 'utf8'));
  const file = join(cwd, 'posts/night.md');
  const header = `---\ntitle: Night train\nclue: true\nfrequency: midnight-radio\nhint: "Look up: the last train"\nencore: Find platform 9\n---\n\nHi`;
  try {
    expect(run(join(import.meta.dir, '../../src/bin.ts')).exitCode).toBe(0);
    await mkdir(join(cwd, 'posts'));
    await writeFile(
      join(cwd, 'build.ts'),
      `import { sideband } from ${JSON.stringify(join(import.meta.dir, '../../src/main.ts'))}; await sideband({source: './posts', output: './public'});`,
    );
    await writeFile(file, header.replaceAll('\n', '\r\n'));
    await writeFile(join(cwd, 'posts/solo.md'), '---\nclue: true\n---\n# Solo\n\nHello');
    const ordinary = '---\ntitle: Unrelated\n---\n\nNo clue';
    await writeFile(join(cwd, 'posts/other.md'), ordinary);
    expect(run('build.ts').exitCode).toBe(0);
    const [post, other, solo] = await read();
    const { splitClue } = await import('../../src/core/clue');
    expect(post.payload.story).toMatchObject({ title: 'Night train', clue: true, summary: 'Hi' });
    expect(splitClue(post.payload.story)).toEqual({
      body: 'Hi',
      details: { frequency: 'midnight-radio', hint: 'Look up: the last train', encore: 'Find platform 9' },
    });
    expect(other.payload.story).toMatchObject({ body: ordinary, clue: false });
    expect(solo.payload.story).toMatchObject({ title: 'Solo', clue: true, body: '# Solo\n\nHello' });
    expect(verify(post.feed, post)).toEqual(post);
    const tampered = structuredClone(post);
    tampered.payload.story.body = tampered.payload.story.body.replace('platform 9', 'platform 4');
    expect(() => verify(post.feed, tampered)).toThrow('signature');
    expect(run('build.ts').exitCode).toBe(0);
    expect(await read()).toHaveLength(3);
    await writeFile(file, header.replace('platform 9', 'platform 7'));
    expect(run('build.ts').exitCode).toBe(0);
    const edited = await read();
    expect(verify(post.feed, edited[3], solo).payload).toMatchObject({
      type: 'amend',
      target: 1,
      story: { clue: true },
    });
    await writeFile(file, header.replace('midnight-radio', 'bad name'));
    expect(run('build.ts').exitCode).not.toBe(0);
    expect(await read()).toEqual(edited);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
