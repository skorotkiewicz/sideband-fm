# Sideband · `sideband-fm`

A Bun + TypeScript feed library and a local reader for signed, append-only publications. The demo has seven fictional stations, twelve original stories and no external content requests.

## Library: publish a Markdown blog

Use `sideband()` from `sideband-fm` to publish a blog. It reads Markdown, signs new posts and edits, and writes the feed files. You don’t need to call the low-level functions yourself.

### One-time setup

To try the unpublished build, run `bun install` and `npm pack` in this repository. Then run these commands from your blog project, **outside the public web root**:

```sh
bun add /path/to/sideband-fm-0.1.0.tgz
bunx sideband-fm init
```

Keep `.sideband/` private and backed up. It holds a plaintext signing key and your publication history. Do not copy it into a public directory or commit it. Running `init` again refuses to overwrite an existing identity.

### Publish on each build

Call `sideband()` from your blog’s build script. It loads the signing key created by `init`:

```ts
import { sideband } from "sideband-fm";

await sideband({
  name: "My Blog",
  url: "https://example.com",
  source: "./posts",
  output: "./public/sideband",
});
```

- The publisher reads top-level `.md` files as plain text (up to 12,000 characters per story). A leading `# Heading` supplies the title. Filenames identify posts: edits become signed amendments, unchanged posts are skipped, and removing files does not retract posts.
- Deploy `feed.json`, `head.json` and `events.json` from the output directory. Optional `name` and `url` are descriptive metadata in `feed.json`, not signed identity proofs. Rebuild and deploy at least weekly before the signed head expires.
- The demo reader still uses its own station catalog, not arbitrary blog URLs.

## Run the demo from source

```sh
bun install
bun start             # http://localhost:3000 (override with PORT)
bun run demo          # five-minute clue hunt and offline bundle check, no browser
bun test
bun run typecheck
```

Restart the server after changing the browser code; it bundles the app at startup.

### Try it

- **Daily Mixtape:** remix for 5, 10 or 15 minutes. Unread stories come first. The default mix contains all three clues.
- **Inspect a signature:** click the purple check by Pixel Dispatch for the pinned key, event hash and headline revision.
- **Pirate radio:** bookmark a story, export a JSON bundle and verify it locally. Try changing a word in the file; verification should fail. This works offline in an already-open tab. A valid signature proves authorship under a particular key, not freshness or the truth of a claim.
- **Stations:** use **+** to manage follows. Press `/` to search. Read state, bookmarks and follows stay in browser storage.

## Low-level API: custom publishers and readers

The same `sideband-fm` package also exports `createIdentity`, `publish`, `verify`, `signHead`, `sync` and `replay`. Use these when you need to create or verify individual events. This standalone example creates a temporary identity, not the persistent blog identity from `init`.

```ts
import { createIdentity, publish, signHead, sync, replay } from 'sideband-fm';

const publisher = createIdentity();
const event = publish(publisher, undefined, {
  type: 'post',
  story: {
    title: 'First transmission', summary: 'On the air.', body: 'Hello, world.',
    minutes: 1, topic: 'Tech', art: 0, clue: false,
  },
});
const head = signHead(publisher, event);
// A real reader gets the pin independently of the untrusted event source.
const verified = await sync(publisher.pin, [], head, async () => [event]);
console.log(replay(verified).posts.get(1)?.story.title);
```

`sync` takes a **previously verified** prefix, an untrusted signed head and a callback `(after, limit) => Promise<events>`. Commit its return value only on success. A changed head causes the reader to fetch the missing suffix in batches of at most 128, never the existing log. Each publisher's signed head and verified events are persisted as a single value. `verifySignature` checks a standalone proof, **not** trust or chain continuity.

## Prototype boundaries

- The local demo generates a single Ed25519 key per station in `.cache/demo-keys.json` (ignored by Git). These are plaintext development secrets. The reader trusts the same-origin catalog on first use and pins it thereafter. If you intentionally reset demo keys, clear browser site data, too.
- `post`, `amend`, `retract` and `move` are supported by the library. `move` records a host hint; this demo never follows arbitrary URLs. The reader renders plain text and locally supplied cover art only.
- No production root-key delegation or rotation, independent fork witnesses, third-party station discovery, RSS/Atom adapter, or offline cold start yet. An isolated reader cannot detect every split view. See `plan.md` for the larger design.
