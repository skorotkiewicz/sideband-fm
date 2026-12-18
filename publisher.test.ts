import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync, verify } from './index';

test('sideband-fm init and publisher share an identity across clean builds', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'sideband-blog-'));
  const init = () => Bun.spawnSync([process.execPath, join(import.meta.dir, 'bin.ts'), 'init'], { cwd });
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
      import { sideband } from ${JSON.stringify(join(import.meta.dir, 'main.ts'))};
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
