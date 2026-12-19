#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { activeSigner, rotate } from './publisher-state.js';
import type { Grant } from './index.js';
import { line, publishProject, rewind, setup } from './cli-project.js';
import { doctor, remix, tune, verifyFeed } from './cli-reader.js';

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
      console.log(banner);
      const grant = await setup(!!values.yes);
      console.log('Sideband initialized.');
      describe(grant.feed, grant);
      console.log(
        'Move .sideband/secret to secure offline storage. Back up .sideband/ privately; never deploy it.',
      );
      console.log('Ready to broadcast! Add a post, then run bunx sideband-fm broadcast.');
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
    case 'broadcast':
      expectArgs();
      return publishProject();
    case 'rewind':
      expectArgs(1, 'diff');
      return rewind(target, !!values.diff);
    case 'doctor':
      expectArgs(1);
      return doctor(target);
    case 'verify':
      expectArgs(1, 'pin');
      return verifyFeed(target, values.pin);
    case 'tune':
      expectArgs(1, 'pin', 'unsigned', 'remove');
      if (Object.keys(values).length > 1) throw new Error('Choose only one tune option.');
      return tune(target, values.pin, values.unsigned, values.remove);
    case 'remix':
      expectArgs(0, 'minutes', 'topic', 'read');
      return remix(Number(values.minutes ?? 10), values.topic ?? '', !!values.read);
    default:
      throw new Error('Unknown command. Run sideband-fm --help.');
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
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
