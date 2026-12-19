import { expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { authorizeSigner, createIdentity, publish, signHead } from '../../src/core/protocol';
import { prepareBroadcast } from '../../src/publisher/publisher';
import { workflow } from '../../src/cli/workflow';

const bin = join(import.meta.dir, '../../src/bin.ts');
const read = (file: string) => readFile(file, 'utf8');
const run = (cwd: string, cmd: string[], env: Record<string, string> = {}, fail = false) => {
  const child = Bun.spawnSync(cmd, {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      CI: 'true',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.org',
      GIT_COMMITTER_EMAIL: 'test@example.org',
      ...env,
    },
  });
  const out = child.stdout.toString() + child.stderr.toString();
  if ((child.exitCode !== 0) !== fail) throw new Error(`Unexpected exit ${child.exitCode}: ${out}`);
  return out;
};
const git = (cwd: string, ...args: string[]) => run(cwd, ['git', ...args]).trim();
const cli = (cwd: string, ...args: string[]) => run(cwd, [process.execPath, bin, ...args]);

async function station() {
  const tmp = await mkdtemp(join(tmpdir(), 'sideband-actions-'));
  const local = join(tmp, 'author');
  const blog = join(tmp, 'blog');
  const state = join(tmp, 'state');
  const seed = join(local, '.sideband/seed');
  const remote = join(tmp, 'remote.git');
  await mkdir(join(local, 'posts'), { recursive: true });
  await mkdir(blog);
  cli(local, 'init', '--yes');
  await writeFile(join(local, 'posts/first.md'), 'Hello');
  const signer = await read(join(local, '.sideband/signer.json'));
  const pin = JSON.parse(signer).grant.feed;
  const path = join(local, '.github/workflows/sideband.yml');
  const key = () => read(join(local, '.sideband/state.key'));
  const config = join(blog, 'sideband.config.json');
  const encrypted = join(state, 'history.enc');
  const output = join(blog, 'public/sideband');
  const ci = async (env: Record<string, string> = {}, fail = false) =>
    run(
      blog,
      [process.execPath, bin, 'broadcast', '--ci', '--pin', pin],
      {
        SIDEBAND_SIGNER: signer,
        SIDEBAND_STATE_KEY: await key(),
        ...env,
      },
      fail,
    );
  const start = async () => {
    await cp(join(local, 'sideband.config.json'), config);
    await cp(join(local, 'posts'), join(blog, 'posts'), { recursive: true });
    git(tmp, 'init', '--bare', remote);
    git(local, 'init', '-b', 'main');
    git(local, 'remote', 'add', 'origin', remote);
    git(seed, 'init', '-b', 'sideband-state');
    git(seed, 'add', '--', 'history.enc');
    git(seed, 'commit', '-m', 'seed');
    git(seed, 'push', remote, 'HEAD:refs/heads/sideband-state');
    git(tmp, 'clone', '--depth=1', '-b', 'sideband-state', `file://${remote}`, state);
  };
  return {
    local,
    tmp,
    blog,
    state,
    remote,
    signer,
    pin,
    path,
    key,
    config,
    encrypted,
    output,
    ci,
    start,
    clean: () => rm(tmp, { recursive: true, force: true }),
  };
}

test('automate prepares a pinned workflow with no secrets and never overwrites it', async () => {
  const s = await station();
  try {
    const out = cli(s.local, 'automate', '--yes');
    const text = await read(s.path);
    const yaml = parse(text);
    expect(yaml.on.push.branches).toEqual(['main']);
    expect(yaml.on.schedule).toHaveLength(1);
    expect(yaml.on.pull_request).toBeUndefined();
    expect(yaml.jobs.publish.environment).toBe('sideband-publisher');
    expect(yaml.jobs.deploy.permissions).toEqual({ pages: 'write', 'id-token': 'write' });
    expect(text).toContain(`--pin ${s.pin}`);
    expect(text).toContain('cancel-in-progress: false');
    for (const secret of [
      await s.key(),
      JSON.parse(s.signer).secret,
      await read(join(s.local, '.sideband/secret')),
    ])
      expect(out + text).not.toContain(secret);
    const oldKey = await s.key();
    expect(run(s.local, [process.execPath, bin, 'automate'], {}, true)).toContain('already exist');
    expect(await s.key()).toBe(oldKey);
    expect(await read(s.path)).toBe(text);
    const artifact = parse(workflow(s.pin, '0.3.0', 'docs/site', false, false));
    expect(artifact.on.push.branches).toEqual(['docs/site']);
    expect(artifact.on.schedule).toBeUndefined();
    expect(artifact.jobs.deploy).toBeUndefined();
    expect(artifact.jobs.publish.steps.at(-1).with.name).toBe('sideband-site');
  } finally {
    await s.clean();
  }
}, 15000);

test('fresh Git runners preserve revisions, skip unnecessary heartbeats, restore and rotate', async () => {
  const s = await station();
  try {
    cli(s.local, 'automate', '--branch', 'trunk', '--deploy', 'artifact', '--no-heartbeat');
    const steps = parse(await read(s.path)).jobs.publish.steps;
    const persist = steps.find((step: { id?: string }) => step.id === 'persist').run;
    const save = async (event = 'push', cwd = s.state, fail = false) => {
      const output = join(s.tmp, 'step-output');
      await writeFile(output, '');
      run(cwd, ['bash', '-c', persist], { GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output }, fail);
      return read(output);
    };
    await s.start();
    const first = await read(s.encrypted);
    expect(await s.ci()).toContain('1 new');
    const checkpoint = await read(s.encrypted);
    expect(checkpoint).not.toEqual(first);
    expect(checkpoint).not.toContain('first.md');
    expect(await save()).toContain('deploy=true');
    expect(git(s.state, 'ls-files')).toBe('history.enc');
    expect(await Bun.file(join(s.blog, '.sideband/signer.json')).exists()).toBe(false);
    const original = await read(join(s.output, 'head.json'));
    await rm(join(s.blog, 'public'), { recursive: true });
    await rm(s.state, { recursive: true });
    git(s.tmp, 'clone', '--depth=1', '-b', 'sideband-state', `file://${s.remote}`, s.state);
    expect(await s.ci()).toContain('1 unchanged');
    expect(await read(join(s.output, 'head.json'))).toEqual(original);
    expect(await read(s.encrypted)).toEqual(checkpoint);
    expect(await save('schedule')).toBe('');
    expect(await save('workflow_dispatch')).toContain('deploy=true');
    const stale = join(s.tmp, 'stale');
    git(s.tmp, 'clone', '-b', 'sideband-state', s.remote, stale);
    await writeFile(join(s.blog, 'posts/first.md'), 'Second edition');
    expect(await s.ci()).toContain('1 amended');
    await save();
    await writeFile(join(stale, 'history.enc'), first);
    expect(await save('push', stale, true)).toBe('');
    git(s.local, 'fetch', 'origin', 'sideband-state');
    expect(cli(s.local, 'automate', '--restore')).toContain('event #2');
    expect(cli(s.local, 'rewind', 'first.md', '--diff')).toContain('+ Second edition');
    cli(s.local, 'rotate');
    const current = await read(join(s.local, '.sideband/signer.json'));
    await s.ci({ SIDEBAND_SIGNER: current });
    await save();
    expect(JSON.parse(await read(join(s.output, 'events.json'))).map((e: any) => e.payload.type)).toEqual([
      'post',
      'amend',
      'rotate',
    ]);
    expect(await s.ci({}, true)).toContain('does not match local history');
  } finally {
    await s.clean();
  }
}, 30000);

test('CI refuses replay, missing state, wrong credentials and symlinks before publication', async () => {
  const s = await station();
  try {
    cli(s.local, 'broadcast');
    cli(s.local, 'automate');
    await s.start();
    const original = await read(s.encrypted);
    expect(await s.ci({ SIDEBAND_STATE_KEY: 'a'.repeat(64) }, true)).toContain('authentication failed');
    expect(await s.ci({ SIDEBAND_SIGNER: 'not-a-secret' }, true)).toContain('Invalid delegated');
    expect(await s.ci({ SIDEBAND_SIGNER: '' }, true)).toContain('Missing SIDEBAND_SIGNER');
    await symlink(s.local, join(s.blog, 'public'));
    expect(await s.ci({}, true)).toContain('regular public/');
    await rm(join(s.blog, 'public'));
    expect(await s.ci()).toContain('1 unchanged');
    expect(await read(s.encrypted)).toBe(original);
    await writeFile(join(s.blog, 'posts/first.md'), 'Correction');
    await s.ci();
    git(s.state, 'commit', '-am', 'correction');
    await writeFile(s.encrypted, original);
    git(s.state, 'commit', '-am', 'replay');
    expect(await s.ci({}, true)).toContain('authentication failed');
    await rm(s.encrypted);
    expect(await s.ci({}, true)).toContain('Missing');
  } finally {
    await s.clean();
  }
}, 20000);

test('a near-expiry head is renewed without appending an event', async () => {
  const root = createIdentity(),
    signer = createIdentity();
  const key = { ...root, secret: signer.secret, grant: authorizeSigner(root, signer.pin) };
  const source = await mkdtemp(join(tmpdir(), 'sideband-heartbeat-'));
  try {
    const story = {
      title: 'Hello',
      body: 'Hello',
      summary: 'Hello',
      minutes: 1,
      art: 0,
      topic: 'Tech' as const,
      clue: false,
    };
    const post = publish(key, undefined, { type: 'post', story });
    const head = signHead(key, post, Date.now() + 60_000);
    await writeFile(join(source, 'Hello.md'), 'Hello');
    const result = await prepareBroadcast({ source, output: 'unused' }, key, {
      head,
      log: [post],
      files: new Map([['Hello.md', 1]]),
    });
    expect(result.snapshot.log).toEqual([post]);
    expect(result.snapshot.head.expires).toBeGreaterThan(head.expires);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});
