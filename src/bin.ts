#!/usr/bin/env node
import { automate, ciBroadcast, restore } from './cli/automate.js';
import { parseArgs } from 'node:util';
import { activeSigner, rotate } from './publisher/state.js';
import type { Grant } from './core/protocol.js';
import { publishProject, rewind, setup } from './cli/project.js';
import { line, PromptCancelled, prompts } from './cli/ui.js';
import { doctor, remix, tune, verifyFeed } from './cli/reader.js';

function describe(root: string, grant?: Grant) {
  console.log(`Publisher root: ${root}`);
  if (!grant) return console.log('Legacy direct signing. Run sideband-fm rotate to enable separate keys.');
  console.log(`Publishing key: ${grant.key}`);
  console.log(`Authorized from event #${grant.start} until ${new Date(grant.expires).toISOString()}`);
}

const banner = '▂ ▅ ▇ ▃ ▆   Sideband FM · Own your frequency.';
const usage = `${banner}

Usage: bunx sideband-fm COMMAND

  init [--yes]                 Set up an identity and sideband.config.json
  broadcast                    Build the signed feed locally
  automate [--yes] [--branch NAME] [--deploy pages|artifact] [--no-heartbeat]
                               Generate GitHub Actions publishing and private seed
  automate --restore           Restore fetched origin/sideband-state for rotation
  identity                     Show public keys and signer expiry
  rotate [--root FILE]         Stage a new signing key
  doctor [URL]                 Check private state, output and optional deployment
  rewind [FILE|ID] [--diff]    Explore verified local revisions
  verify [URL] [--pin ROOT]    Verify a signed station or local output
  tune [URL] [--pin ROOT | --unsigned | --remove]
                               List, subscribe or forget CLI stations
  remix [--minutes N] [--topic TOPIC] [--read]
                               Refresh CLI stations and make a mixtape`;

async function run([cmd, ...args]: string[]) {
  if (!cmd || ['help', '--help', '-h'].includes(cmd) || args.includes('--help')) return console.log(usage);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      yes: { type: 'boolean', short: 'y' },
      branch: { type: 'string' },
      deploy: { type: 'string' },
      'no-heartbeat': { type: 'boolean' },
      restore: { type: 'boolean' },
      ci: { type: 'boolean' },
      diff: { type: 'boolean' },
      root: { type: 'string' },
      pin: { type: 'string' },
      unsigned: { type: 'boolean' },
      remove: { type: 'boolean' },
      read: { type: 'boolean' },
      minutes: { type: 'string' },
      topic: { type: 'string' },
    },
  });
  function expectArgs(max = 0, ...flags: string[]) {
    if (positionals.length > max || Object.keys(values).some((key) => !flags.includes(key)))
      throw new Error(`Invalid arguments for ${cmd}. Run sideband-fm --help.`);
  }
  const [target] = positionals;
  if (values.pin !== undefined && !/^[0-9a-f]{64}$/.test(values.pin))
    throw new Error('Expected a 64-character lowercase hex root.');
  switch (cmd) {
    case 'init': {
      expectArgs(0, 'yes');
      const ui = values.yes ? undefined : await prompts();
      if (ui) ui.intro(banner);
      else console.log(banner);
      const grant = await setup(ui);
      const safety =
        'Move .sideband/secret to secure offline storage. Back up .sideband/ privately; never deploy it.';
      const next = 'Ready to broadcast! Add a post, then run bunx sideband-fm broadcast.';
      if (ui) {
        ui.note(
          `Publisher root: ${grant.feed}\nPublishing key: ${grant.key}\nAuthorized until ${new Date(grant.expires).toISOString()}`,
          'Station ready',
        );
        ui.log.warn(safety);
        ui.outro(next);
      } else {
        console.log('Sideband initialized.');
        describe(grant.feed, grant);
        console.log(safety);
        console.log(next);
      }
      return;
    }
    case 'identity': {
      expectArgs();
      const signer = await activeSigner();
      return describe(signer.pin, signer.grant);
    }
    case 'rotate': {
      expectArgs(0, 'root');
      const grant = await rotate(values.root);
      describe(grant.feed, grant);
      return console.log('New signing key staged. Rebuild and deploy the feed to publish the rotation.');
    }
    case 'automate':
      if (values.restore) {
        expectArgs(0, 'restore');
        return restore();
      }
      expectArgs(0, 'yes', 'branch', 'deploy', 'no-heartbeat');
      return automate(
        {
          branch: values.branch,
          deploy: values.deploy,
          heartbeat: values['no-heartbeat'] ? false : undefined,
        },
        values.yes ? undefined : await prompts(),
      );
    case 'broadcast':
      if (values.ci) {
        expectArgs(0, 'ci', 'pin');
        if (!values.pin) throw new Error('CI publishing requires --pin ROOT.');
        return ciBroadcast(values.pin);
      }
      expectArgs();
      return publishProject(await prompts());
    case 'rewind':
      expectArgs(1, 'diff');
      return rewind(target, !!values.diff, target ? undefined : await prompts());
    case 'doctor':
      expectArgs(1);
      return doctor(target, await prompts());
    case 'verify':
      expectArgs(1, 'pin');
      return verifyFeed(target, values.pin);
    case 'tune':
      expectArgs(1, 'pin', 'unsigned', 'remove');
      if (Object.keys(values).length > 1) throw new Error('Choose only one tune option.');
      return tune(
        target,
        values.pin,
        values.unsigned,
        values.remove,
        target && !Object.keys(values).length ? await prompts() : undefined,
      );
    case 'remix':
      expectArgs(0, 'minutes', 'topic', 'read');
      return remix(
        Number(values.minutes ?? 10),
        values.topic ?? '',
        !!values.read,
        values.minutes === undefined && values.topic === undefined ? await prompts() : undefined,
      );
    default:
      throw new Error('Unknown command. Run sideband-fm --help.');
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  if (error instanceof PromptCancelled) {
    (await prompts())?.cancel('Cancelled.');
    process.exitCode = 130;
  } else {
    const e = error as NodeJS.ErrnoException;
    console.error(
      line(
        e.code === 'EEXIST'
          ? 'Existing project or active build. Nothing was overwritten.'
          : e.code === 'ENOENT'
            ? `Missing file or directory: ${e.path ?? 'check project state and paths'}`
            : error instanceof SyntaxError
              ? 'Invalid JSON in Sideband state or feed.'
              : e.message,
      ),
    );
    process.exitCode = 1;
  }
}
