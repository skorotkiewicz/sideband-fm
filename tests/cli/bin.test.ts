import { expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdentity, publish, signHead } from '../../src/core/protocol';

async function temporaryCli() {
  const cwd = await mkdtemp(join(tmpdir(), 'sideband-cli-'));
  const path = (p: string) => join(cwd, p);
  const cli = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../../src/bin.ts'), ...args], {
      cwd,
      env: { ...process.env, SIDEBAND_READER_DIR: path('reader') },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, out, err] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, out, err };
  };
  return {
    path,
    cli,
    async run(...args: string[]) {
      const { exit, out, err } = await cli(...args);
      if (exit) throw new Error(`${args[0]} failed: ${err}`);
      return out;
    },
    clean: () => rm(cwd, { force: true, recursive: true }),
  };
}

test('CLI publisher: create config, broadcast, inspect edits, diagnose stale and altered output', async () => {
  const { path, cli, run, clean } = await temporaryCli();
  try {
    await run('init', '--yes');
    const read = (file: string) => readFile(path(file), 'utf8');
    const original = await read('sideband.config.json');
    expect(JSON.parse(original)).toEqual({ source: './posts', output: './public/sideband' });
    expect((await cli('init')).exit).toBe(1);
    expect(await read('sideband.config.json')).toBe(original);
    expect((await cli('doctor')).err).toContain('No signed history');
    await mkdir(path('posts'));
    const post = path('posts/test.md');
    await writeFile(post, '---\nclue: true\n---\nHello');
    expect(await run('broadcast')).toContain('1 new   ~ 0 amended   = 0 unchanged   ◇ 1 clues');
    expect(await run('broadcast')).toContain('1 unchanged');
    const pin = JSON.parse(await read('public/sideband/feed.json')).pin;
    expect(await run('verify', '--pin', pin)).toContain('Local feed · 1 verified event');
    expect((await cli('verify', '--pin', 'f'.repeat(64))).exit).toBe(1);
    await writeFile(post, 'Hello, world!');
    expect(await run('broadcast')).toContain('1 amended');
    expect(await run('rewind')).toContain('test.md');
    expect(await run('rewind', 'test.md', '--diff')).toContain('- Hello\n+ Hello, world!');
    expect(await run('rewind', '1')).toContain('Hello, world!');
    expect((await cli('rewind', 'missing.md')).exit).toBe(1);
    expect(await run('doctor')).toContain('history agree');
    if (process.platform !== 'win32') {
      await chmod(path('.sideband/signer.json'), 0o644);
      expect((await cli('doctor')).err).toContain('permissions');
      await chmod(path('.sideband/signer.json'), 0o600);
    }
    await run('rotate');
    expect((await cli('doctor')).err).toContain('Staged rotation');
    await run('broadcast');
    expect(await run('doctor')).toContain('3 verified events');
    const events = 'public/sideband/events.json';
    await writeFile(path(events), (await read(events)).replace('Hello', 'Other'));
    expect((await cli('verify')).exit).toBe(1);
    expect((await cli('doctor')).exit).toBe(1);
  } finally {
    await clean();
  }
}, 30000);

test('CLI init keeps custom config and supports unsigned XML input without changing the library', async () => {
  const { path, run, cli, clean } = await temporaryCli();
  try {
    const file = path('sideband.config.json');
    const config = JSON.stringify({
      source: 'rss.xml',
      output: './build',
      name: 'Radio',
      url: 'https://radio.example',
    });
    await writeFile(file, config);
    await writeFile(
      path('rss.xml'),
      '<rss version="2.0"><channel><title>News</title><item><title>Hello</title><description>Text</description></item></channel></rss>',
    );
    await run('init');
    expect(await readFile(file, 'utf8')).toBe(config);
    expect(await run('broadcast')).toContain('Radio');
    expect(await run('verify')).toContain('1 live post');
    await writeFile(file, JSON.stringify({ source: 'rss.xml', output: '.sideband/' }));
    expect((await cli('broadcast')).err).toContain('separate');
  } finally {
    await clean();
  }
}, 10000);

test('CLI reader: discover, pin, reject forks and rollbacks, refresh unsigned XML, and forget stations', async () => {
  const { path, cli, run, clean } = await temporaryCli();
  const key = createIdentity();
  const story = {
    title: 'Signal\x1b[31m',
    body: 'Hello',
    topic: 'Tech' as const,
    minutes: 2,
    summary: 'Test',
    clue: false,
    art: 0,
  };
  const first = publish(key, undefined, { type: 'post', story });
  const edit = publish(key, first, { type: 'amend', target: 1, story: { ...story, title: 'Update' } });
  const fork = publish(key, first, { type: 'amend', target: 1, story: { ...story, title: 'Fork' } });
  let events = [first];
  let pin = key.pin;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req) {
      switch (new URL(req.url).pathname) {
        case '/':
          return new Response(
            '<link rel="alternate" type="application/vnd.sideband+json" href="/radio/feed.json">',
          );
        case '/radio/feed.json':
          return Response.json({ name: 'Station', pin, head: 'head.json', events: 'events.json' });
        case '/radio/head.json':
          return Response.json(signHead(key, events.at(-1)!));
        case '/radio/events.json':
          return Response.json(events);
        case '/atom.xml':
          return new Response(
            '<feed xmlns="http://www.w3.org/2005/Atom"><title>News</title><entry><id>one</id><title>Note</title><content>Text</content></entry></feed>',
          );
        default:
          return new Response('', { status: 404 });
      }
    },
  });
  const url = server.url.href,
    feed = url + 'radio/feed.json',
    atom = url + 'atom.xml';
  const file = path('reader/stations.json');
  try {
    expect(await run('verify', url)).toContain('Unpinned root');
    expect((await cli('tune', url)).err).toContain('--pin');
    expect((await cli('tune', url, '--pin', '0'.repeat(64))).exit).toBe(1);
    expect(await run('tune', url, '--pin', pin)).toContain('Tuned in');
    expect(await run('tune', feed)).toContain('Updated');
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await run('remix')).not.toContain('\x1b');
    expect(await run('remix', '--read')).toContain('Hello');
    events = [first, edit];
    expect(await run('remix', '--minutes', '2')).toContain('Update');
    const checkpoint = await readFile(file, 'utf8');
    expect(JSON.parse(checkpoint)).toHaveLength(1);
    expect(JSON.parse(checkpoint)[0].seq).toBe(2);
    events = [first, fork];
    expect((await cli('remix')).err).toContain('Conflicting history');
    events = [first];
    expect((await cli('verify', feed)).err).toContain('Rollback');
    pin = '0'.repeat(64);
    expect((await cli('tune', feed)).err).toContain('key changed');
    expect(await readFile(file, 'utf8')).toBe(checkpoint);
    expect((await cli('verify', atom)).err).toContain('Unsigned Atom');
    expect((await cli('tune', atom)).err).toContain('--unsigned');
    await run('tune', atom, '--unsigned');
    expect(await run('tune')).toContain('Unsigned Atom');
    await run('tune', feed, '--remove');
    expect(await run('remix', '--minutes', '1')).toContain('Unsigned Atom');
    await run('tune', atom, '--remove');
    expect(await run('tune')).toContain('No CLI subscriptions');
  } finally {
    server.stop(true);
    await clean();
  }
}, 30000);

// Exercise the real key handling, not just the non-TTY fallback used above.
test.skipIf(process.platform === 'win32' || !Bun.Terminal)(
  'Clack init: cancellation, keyboard selection and CI bypass',
  async () => {
    const { path, clean } = await temporaryCli();
    async function init(steps: [string, string][], ci = 'false') {
      let pending = '';
      const child = Bun.spawn([process.execPath, join(import.meta.dir, '../../src/bin.ts'), 'init'], {
        cwd: path('.'),
        env: { ...process.env, CI: ci, NO_COLOR: '1' },
        terminal: {
          cols: 110,
          data(terminal, bytes) {
            pending += Buffer.from(bytes).toString();
            const step = steps[0];
            if (step && pending.includes(step[0])) {
              pending = '';
              steps.shift();
              terminal.write(step[1]);
            }
          },
        },
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        const status = await child.exited;
        expect(steps).toHaveLength(0);
        return status;
      } finally {
        clearTimeout(timer);
        child.terminal?.close();
      }
    }
    try {
      expect(await init([['Station name', '\x03']])).toBe(130);
      expect(await Bun.file(path('sideband.config.json')).exists()).toBe(false);
      expect(await Bun.file(path('.sideband/secret')).exists()).toBe(false);
      expect(
        await init([
          ['Station name', 'Night Radio\r'],
          ['Website URL', '\r'],
          ['Content source', '\x1b[B\r'],
          ['XML file or feed URL', '\r'],
          ['Output directory', '\r'],
        ]),
      ).toBe(0);
      expect(await Bun.file(path('sideband.config.json')).json()).toEqual({
        name: 'Night Radio',
        source: './public/rss.xml',
        output: './public/sideband',
      });
      await rm(path('.sideband'), { recursive: true });
      await rm(path('sideband.config.json'));
      expect(await init([], '1')).toBe(0);
      expect(await Bun.file(path('sideband.config.json')).json()).toEqual({
        source: './posts',
        output: './public/sideband',
      });
    } finally {
      await clean();
    }
  },
  20000,
);
