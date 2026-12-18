#!/usr/bin/env node
import { activeSigner, initialize, rotate } from './publisher-state.js';
import type { Grant } from './index.js';

function describe(root: string, grant?: Grant) {
  console.log(`Publisher root: ${root}`);
  if (!grant) return console.log('Legacy direct signing. Run sideband-fm rotate to enable separate keys.');
  console.log(`Publishing key: ${grant.key}`);
  console.log(`Authorized from event #${grant.start} until ${new Date(grant.expires).toISOString()}`);
}

const args = process.argv.slice(2);
try {
  if (args.length === 1 && args[0] === 'init') {
    const grant = await initialize();
    console.log('Sideband initialized.');
    describe(grant.feed, grant);
    console.log(
      'Move .sideband/secret to secure offline storage. Back up .sideband/ privately; never deploy it.',
    );
  } else if (args.length === 1 && args[0] === 'identity') {
    const signer = await activeSigner();
    describe(signer.pin, signer.grant);
  } else if (args[0] === 'rotate' && (args.length === 1 || (args.length === 3 && args[1] === '--root'))) {
    const grant = await rotate(args[2]);
    describe(grant.feed, grant);
    console.log('New signing key staged. Rebuild and deploy the feed to publish the rotation.');
  } else {
    console.log('Usage: bunx sideband-fm init | identity | rotate [--root FILE]');
    if (args.length && args[0] !== '--help' && args[0] !== '-h') process.exitCode = 1;
  }
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(
    code === 'EEXIST'
      ? 'Existing project or active build. Nothing was overwritten.'
      : code === 'ENOENT'
        ? 'Missing Sideband state or root file. Check the project and --root path.'
        : error instanceof SyntaxError
          ? 'Invalid Sideband state.'
          : (error as Error).message,
  );
  process.exitCode = 1;
}
