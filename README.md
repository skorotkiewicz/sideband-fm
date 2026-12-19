# Sideband · `sideband-fm`

A Bun + TypeScript feed library and a local reader for signed, append-only publications. The demo has seven fictional stations, twelve original stories and no external content requests until you look up a blog or feed.

## 0.3.0 · Automatic Transmission

Publish from your terminal without writing TypeScript. In a **new project outside the public web root**, accept the Markdown defaults for this example:

```sh
bun add sideband-fm
bunx sideband-fm init
mkdir -p posts
echo 'Hello, world!' > posts/hello.md
bunx sideband-fm broadcast
bunx sideband-fm doctor
```

Back up `.sideband/` privately and move `.sideband/secret` offline. Never serve or commit that directory. `broadcast` builds **local files**, not a deployment. Upload `feed.json`, `head.json` and `events.json` from the output directory together. Rebuild and deploy before the checkpoint expires, even without edits.

`init` prompts for the station name, optional website URL, Markdown or RSS/Atom source and output. `init --yes` or noninteractive input uses `./posts` and `./public/sideband` without prompts. Existing configuration is reused, not replaced. `init` never overwrites an existing identity.

**Interactive terminal:** Use ↑/↓ and Enter to select a source, post, revision or topic. Press Ctrl+C to cancel a prompt. `rewind` opens the post picker; `rewind --diff` compares a chosen edit with its predecessor. `remix` asks for a budget and topic. New subscriptions default to **No** until you confirm the publisher root or accept unsigned XML.

**Automation:** Clack loads only for interactive commands with both stdin and stdout connected to a terminal. Set `CI=1` to force plain output and skip prompts even with a terminal. `rewind hello.md`, `remix --minutes 10` and `init --yes` bypass the pickers. Use `tune URL --pin ROOT` or `tune URL --unsigned` for unattended subscriptions.

**Upgrading an existing blog?** Do not run `init` again. Keep your original private state. To use the CLI, copy the same settings from your `sideband()` call to `sideband.config.json` in your project root:

```json
{
  "name": "Midnight Thoughts",
  "url": "https://example.com",
  "source": "./posts",
  "output": "./public/sideband"
}
```

`name` and `url` are optional. `source` can also be a local XML file or a direct HTTPS RSS/Atom URL. Only use trusted configurations. Run the commands from the project root.

| `bunx sideband-fm …` | Action |
| --- | --- |
| `automate` | Generate a GitHub Actions publisher, encrypted seed and private state key. |
| `automate --restore` | Check and restore a freshly fetched `origin/sideband-state` before key rotation. |
| `broadcast` | Sign changes, count new/edited/unchanged posts and current clues, refresh the head. |
| `identity` / `rotate [--root FILE]` | Inspect public keys or stage a rotation for the next build. |
| `rewind` | List the private, verified publication history. |
| `rewind hello.md --diff` | Compare consecutive edits. Use `rewind 1` for the post originally published at event #1. |
| `doctor [URL]` | Check identity, signer, key permissions (POSIX), private history and current output. Optionally compare the deployed checkpoint. |
| `verify [URL] [--pin ROOT]` | Verify a complete signed feed and head without subscribing. With no URL, check the configured local output. |

### Git-native publishing

Run `bunx sideband-fm automate` **in your blog**, after `init`. For an existing feed, use the original `.sideband/` with the latest verified `history.json`, not a fresh identity. The generator does not contact GitHub, commit, push or upload secrets. It refuses to overwrite a workflow, seed or state key. The generated job installs the exact CLI release that generated it, so that version must be on npm.

```sh
bunx sideband-fm automate --yes                    # main, GitHub Pages, daily check
# Or adapt to an existing deployment pipeline:
bunx sideband-fm automate --branch main --deploy artifact --no-heartbeat
```

Choose **one** setup. Use a local Markdown directory or local RSS/Atom file in the repo and `output: "./public/sideband"`. Commit the source, config and any ready-to-serve website files under `public/`. The workflow never runs blog build scripts. It uploads **all of `public/`**, not a single feed: use `--deploy artifact` to download `sideband-site` in an existing deployment job instead of replacing a Pages site. Keep secrets and drafts out of `public/`. Symlinks in the source path or public tree are refused.

#### One-time handoff

1. Start with a GitHub repository that already has a protected default branch. For daily scheduling, use that branch as the publishing branch. Protect changes to the workflow and publication sources. Create a GitHub environment named `sideband-publisher`, restrict deployments to the publishing branch, and set the two **environment** secrets below with [GitHub CLI](https://cli.github.com/). Anyone able to change a trusted workflow can use its secrets. Do not grant access to PRs or arbitrary branches.

   ```sh
   gh secret set SIDEBAND_SIGNER --env sideband-publisher < .sideband/signer.json
   gh secret set SIDEBAND_STATE_KEY --env sideband-publisher < .sideband/state.key
   ```

2. Back up `.sideband/` privately. Keep `.sideband/secret` offline. Seed a **separate, parentless branch** once, from the blog root. The commands below stage only `history.enc` in an isolated Git directory. Never force-push or recreate an existing state branch.

   ```sh
   git -C .sideband/seed init -b sideband-state
   git -C .sideband/seed add -- history.enc
   git -C .sideband/seed commit -m 'Initialize Sideband checkpoint'
   git -C .sideband/seed push "$(git remote get-url origin)" HEAD:refs/heads/sideband-state
   ```

3. **Block deletion and force pushes on `sideband-state`**, including administrator bypass where possible. Allow the publisher workflow to push ordinary fast-forward commits (`contents: write`). For Pages, select **Settings → Pages → Source → GitHub Actions**. Review and push `.github/workflows/sideband.yml`, `sideband.config.json`, your posts and public assets. Never add `.sideband/` to the blog commit.

CI is now the sole publisher. Push edits as usual. The job checks out the latest publishing branch, opens the AES-256-GCM encrypted history with its separate state key, verifies the signed events against the pinned root, and signs only new posts, edits or a staged rotation. It verifies all three public files before saving state. No root key, delegated key or plaintext filename map is committed to the state branch. The signing step receives the delegated key in memory. Keep the state key stable across signer rotations.

Jobs are serialized. A stale writer cannot replace a newer checkpoint: the push requires the exact previous commit. An old ciphertext copied into a new commit fails authentication because each snapshot is bound to the publisher and its parent commit. **The protected branch tip is the trust anchor.** A fresh runner cannot detect an administrator rewinding the entire branch to an older valid commit. Keep independent backups. Do not run `broadcast` locally on this identity while CI is active.

The scheduled check runs daily at 04:17 UTC and refreshes a head with three days or less remaining without creating fake posts. Unchanged scheduled runs skip deployment. Pushes and manual runs can redeploy unchanged output. If deployment fails after the checkpoint was saved, rerun manually; **do not revert state**. GitHub may delay schedules or disable them on inactive repositories. Monitor Actions and the public head expiry. If a key or checkpoint is missing, restore a verified backup, never initialize CI from scratch.

#### Renew the delegated signer

Actions warns when the 90-day grant has 14 days or less left. Pause automatic runs and wait for any active run to finish. On the trusted author machine, fetch the state branch and restore its verified history before authorizing a replacement:

```sh
git fetch origin refs/heads/sideband-state:refs/remotes/origin/sideband-state
bunx sideband-fm automate --restore
bunx sideband-fm rotate --root /offline/sideband-root
gh secret set SIDEBAND_SIGNER --env sideband-publisher < .sideband/signer.json
```

Back up the new signer, re-enable the workflow and run it manually. The next publication records the rotation. `--restore` refuses a shorter or conflicting local prefix; it never replaces the local keys.

### Read from the terminal

No publisher identity, Bun server or browser required. Use a domain, blog URL or direct feed URL. Check the root against a trusted source **before** pinning: a successful unpinned verification only proves internal consistency. Noninteractive subscriptions require `--pin` followed by the confirmed 64-character public root, or `--unsigned` for RSS/Atom.

```sh
bunx sideband-fm verify https://example.com/sideband/feed.json
bunx sideband-fm tune https://example.com/sideband/feed.json
bunx sideband-fm tune https://example.org/rss.xml --unsigned
bunx sideband-fm tune
bunx sideband-fm remix --minutes 10 --topic Tech --read
bunx sideband-fm tune https://example.org/rss.xml --remove
```

`tune` lists subscriptions. Use the exact listed URL to remove a station and its checkpoint. `remix` fetches current stories and prints summaries, or full text with `--read`. The default budget is 10 minutes (1–240). It skips failed stations and exits nonzero if any failed. Network requests use HTTPS or local HTTP, without redirects or credentials. Signed feeds are checked against saved roots and event hashes; XML stays unsigned.

CLI subscriptions live in `~/.sideband-fm/stations.json` (override the directory with `SIDEBAND_READER_DIR`). This file contains station URLs, names and trust checkpoints, not articles or reading history. It is separate from the web reader and the publisher’s `.sideband/` directory.

## Library: publish a blog

Use `sideband()` from `sideband-fm` to publish a blog. It reads Markdown, RSS 2.0 or Atom, signs new posts and edits, and writes the feed files. You don’t need to call the low-level functions yourself.

### One-time setup

Run these commands from your blog project, **outside the public web root**:

```sh
bun add sideband-fm
bunx sideband-fm init
```

`init` prints the **publisher root** (permanent public identity) and **publishing key** (replaceable signer). Share the public root via a trusted channel so readers can compare it. Running `init` twice will not overwrite a project.

- **`.sideband/secret`** is the plaintext root secret. Back it up securely and move it offline after initialization. New projects do not need it for routine builds.
- **`.sideband/signer.json`** contains the current private publishing key and a public authorization valid for 90 days. Protect this file like a password.
- **`.sideband/history.json`** is the private build checkpoint, including the mapping from articles to original event numbers. Persist it across builds. Back it up with the current signer.

Never commit or serve `.sideband/`. Deploy only the public output. An older project without `signer.json` still uses `.sideband/secret` for builds until its first rotation.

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
- Deploy `feed.json`, `head.json` and `events.json` from the output directory. Rebuild and deploy before the head expires (seven days or the signing key expiry, whichever is earlier). With a delegated signer and a `name`, the signed head also authenticates the name and optional HTTP(S) `url`. These are publisher claims, not proof of domain ownership. Manifest metadata alone is not trusted.

### Inspect and rotate signing keys

Use `bunx sideband-fm identity` in the project to check the root, publishing key and expiry. **Do not run `init` to rotate.** Once you have published at least one post:

1. Upgrade the publisher and readers to 0.0.6 or newer. Back up the latest private state. A 0.0.5 feed keeps its original pin, events and article IDs. Older readers cannot verify the new format after rotation.
2. Stop builds. On a trusted machine with the latest `.sideband/history.json`, run:

   ```sh
   bunx sideband-fm rotate --root /path/to/offline/secret
   ```

   `--root` takes a **file path**, never the secret itself. For the first rotation of an existing site with `.sideband/secret` still in place, `bunx sideband-fm rotate` uses that file. Move it offline afterward. For an isolated rotation, preinstall the CLI on the offline machine, transfer the latest trusted history there, then transfer just the new private `signer.json` securely back into the build project. Do not copy the root to CI.
3. Run your usual `sideband()` build and deploy all three JSON files together. The next build appends one `rotate` event even if no articles changed. The rotation command alone does not publish. No resubscription is needed. Rotate again **before 90 days**. If the signer has expired or been lost, the root and the last trusted history can still authorize its replacement.

A grant binds the root, publishing key, validity interval, next sequence and preceding event hash. New heads must use the final event’s authorization. A reader that has observed a rotation rejects the old signer, while historical revisions remain verifiable. Rotation is not retroactive revocation: isolated readers can still be shown a fork by a compromised, unexpired key. Use a known-good checkpoint for recovery. Losing or compromising the **root** requires a new identity and independent confirmation by subscribers.

### Add a cover image

Put a PNG, JPEG or WebP file (up to 192 KiB) beside the Markdown file. For `posts/hello.md` and `posts/sunrise.jpg`, use a standalone image line:

```md
![Sunrise over the lake](sunrise.jpg)

Hi!
```

Run the publisher again and sync the reader. The first standalone image is the cover in the list and the article. Its bytes and alt text are part of the signed story, so changing only the image creates an amendment. Use a simple filename without spaces, not a URL, symlink or parent path. Images are embedded in `events.json`; the current reader limits the entire log to 2 MB, including old revisions. Older readers with a strict text-only schema must be updated before they can verify stories with images.

### Hide clues in Markdown

Put this YAML block at the very top of a post. `clue: true` is the only required setting.

```md
---
title: The forgotten transmission
clue: true
hint: Listen for the last train
encore: The station clock stopped at 03:17.
---

At midnight the platform radio came to life.
```

- **Solo hunt:** mark three different posts on your blog. Leave out `frequency` on all three.
- **Shared hunt:** add `frequency: midnight-radio` inside the block. Three different Sideband publishers use that same name. Each verified root counts once, even across multiple posts or a key rotation. Names are public labels, not proof of collaboration. Use 1–48 lowercase letters, digits and single internal hyphens.
- **Hints and rewards:** `hint` (up to 120 characters) replaces the article title in the hint list. `encore` (up to 1,000 characters) contributes a bonus message shown with its authoring station after three finds. Without a custom reward the reader shows a short bonus story. Quote YAML strings containing `: ` or `#`.

Rebuild the feed, deploy, then sync. Open **Secret frequency** in the sidebar to choose a hunt. Opening a clue article counts automatically. Progress uses local reading history; clearing it resets every hunt. Removing a station removes its contributions. The built-in demo hunt stays separate. Set `clue: false` to retire a clue in a signed edit.

**For fun, not secrecy:** the hint and reward are public signed text, not encrypted. Wire v1 keeps the `clue` boolean and stores optional details in a footer in `story.body`. Older readers may display the footer. The 12,000-character body limit includes it. Custom publishers can set `clue: true` with `body: clueBody(text, { frequency, hint, encore })`; after verification, use `splitClue(story)` to read `{ body, details }` without modifying the signed event.

### Import an existing RSS or Atom feed

To publish a signed copy of your own feed, initialize once as above, then pass a **local XML file** or a **direct HTTPS feed URL** instead of the Markdown directory:

```ts
import { sideband } from "sideband-fm";

await sideband({
  source: "./public/rss.xml", // or "https://example.com/atom.xml"
  output: "./public/sideband",
});
```

Run again to import edits. Keep the source path/URL stable: IDs are scoped to that source. The importer uses the RSS GUID or Atom ID, then the article link, title or text as a fallback. Unchanged entries are skipped; items that leave the feed are not retracted. Each imported story credits the feed and includes the author, date and link when available. **Your signature authenticates your copy, not the original publisher.** The event time is the import time.

Only configure trusted source locations, never visitor-submitted URLs. Network imports omit credentials, refuse redirects, and require HTTPS except on localhost or 127.0.0.1. The output is Sideband JSON, not a replacement for your XML files.

## Reader

### Sideband Desktop · 0.1.0

The Tauri v2 app embeds the same `web/` reader without the sample stations. No Bun server is needed. Enter a blog or feed URL on the welcome screen, click **Add station**, and review the publisher key or unsigned notice before subscribing. Removing the last station brings back the welcome screen. Existing desktop libraries keep their own stations, pins and reading history; only demo entries are retired. Discovery and sync use native HTTP; signatures, pinning and Rewind still run in the shared reader. Desktop uses SQLite for subscriptions, pinned keys, cached feeds and revisions, reading history, bookmarks, clue progress and mixtape settings. The browser reader and CLI keep their own libraries.

**Upgrading Desktop:** Close any older copies first. On the first launch, Desktop imports its previous WebKit records automatically, then clears those records only after SQLite commits. Subsequent launches use an ephemeral webview. No resubscription or publisher key change is needed. Avoid running older builds after migration: they cannot see the SQLite library.

On Linux, the database is `${XDG_DATA_HOME:-$HOME/.local/share}/org.sekor.sideband/reader.sqlite3`. Close Desktop before making a backup. This is a private local file, not an encrypted vault.

The [Sideband Desktop release workflow](.github/workflows/desktop-not.yml) builds native Linux x64 and ARM64 `.tar.gz` archives, a universal macOS DMG (Apple Silicon and Intel), and a Windows x64 NSIS installer. Run it manually in GitHub Actions for downloadable artifacts **without publishing**. The Mac app is ad-hoc signed but not notarized; the Windows installer is unsigned.

To publish, push a `desktop-v` tag matching the version in `src-tauri/tauri.conf.json` (for example, `desktop-v0.1.0`). Once all four builds pass, the workflow creates a GitHub Release with the four packages and `SHA256SUMS`. Library tags such as `v0.2.0` do not trigger it.

**Linux downloads:** Choose `sideband-linux-x86_64.tar.gz` (Intel/AMD) or `sideband-linux-aarch64.tar.gz` (ARM64). Extract the archive and run `./bin/sideband-desktop` inside the extracted folder. The binaries require glibc 2.35+, GTK 3, WebKitGTK 4.1 and OpenSSL 3. No FUSE is needed. For desktop menu integration, install the included `bin/` and `share/` trees under `~/.local/` and make sure `~/.local/bin` is on your desktop session’s `PATH`.

To build from source, install Bun, stable Rust/Cargo, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS. SQLite is bundled; no separate SQLite install is needed. From the repository root:

```sh
bun install
bun run desktop:dev                 # builds the assets, then launches Sideband
bun run desktop:build --no-bundle   # build the release executable only
bun run desktop:build               # package an AppImage, DMG, or NSIS installer
```

Restart `desktop:dev` after changing the web assets. The standalone executable requires the system webview libraries, not Bun or Rust. AppImage packaging remains available for local Linux builds only and may download extra tooling. For a smaller build footprint, set `CARGO_BUILD_JOBS=1`. To test the native transport independently, run `bun run desktop:assets` then `cargo test --manifest-path src-tauri/Cargo.toml`.

**Local feeds (Desktop and browser):** enter `localhost:4321`, `http://127.0.0.1:8080/rss.xml` or a local Sideband manifest in the normal station form. No port configuration, restart or separate permission prompt is needed. The reader only requests the supported public feed paths on that HTTP origin. Subscribed feeds sync automatically on launch and on manual sync. Removing a station stops future syncs and deletes its local data.

Both readers follow up to five redirects within a single nine-second timeout. Public HTTPS requests stay public HTTPS; every hop checks all DNS answers and connects to validated addresses. Local redirects stay on the original HTTP host and port, with the same feed path restrictions. Cookies and credentials are not forwarded. Redirects do not change a pinned publisher key.

### Read a Sideband feed

Open **Stations → +**, enter a domain (`example.com`), a blog URL, or a direct `feed.json` URL and click **Check feed**. Check the discovered URL and compare the public key with the one from `init` before clicking **Subscribe**. Subsequent syncs use the saved manifest URL and pinned root, not the blog page. Open **Stations → + → fingerprint** to inspect the root and signing periods. Rewind shows the signing key used for the selected revision.

For automatic discovery, serve the feed at `/sideband/feed.json` or advertise a different same-origin location in the blog’s HTML `<head>`:

```html
<link rel="alternate" type="application/vnd.sideband+json" href="/news/sideband/feed.json">
```

The reader tries the advertised link first, then `/sideband/feed.json`, then `/.well-known/sideband.json` (a Sideband manifest with `head.json` and `events.json` beside it). For local development it also checks `/public/sideband/feed.json`. Direct manifest URLs skip discovery. Once a manifest is found, verification failures stop the lookup.

The **browser** reader sends feed URLs to `POST /api/fetch-feed` on its own loopback Bun server. Bun retrieves the content for discovery and sync; the browser parses it and checks Sideband signatures against the pinned root. Desktop passes the URL to a scoped Rust command instead. Neither reader needs a third-party relay or publisher CORS headers.

- **Hosted blogs:** use public HTTPS (port 443). Both readers refuse credentials and private network destinations. Responses are limited to 2 MB after decompression.
- **Local testing:** use `localhost` or `127.0.0.1` over HTTP on any valid port except the browser reader’s own port. Only the standard Sideband files and XML paths below are accessible, not the local homepage or arbitrary files. Serve only your blog’s `public/` directory to keep the signing key private.

### Unfollow or remove a station

Open **Stations → +**. Click **Following** to stop syncing but keep the station and its data. To forget a station you added, click its trash icon, check the name and URL, then choose **Remove permanently**. This clears its cached articles, bookmarks and reading history from this reader. For Sideband, it also forgets the pinned root and verified history, so confirm the key again if you resubscribe. The browser’s built-in demo stations can only be unfollowed.

### Read RSS and Atom directly

In **Stations → +**, enter a direct RSS or Atom URL, or a blog URL. Choose **Check feed → Subscribe**. No signing key or conversion is required. Blog discovery prefers Sideband, then checks same-origin RSS/Atom `<link rel="alternate">` tags and `/rss.xml`, `/atom.xml`, `/feed.xml`. A signed subscription never switches to XML on sync.

- **Unsigned** articles support search, saves, mixtapes and read history. Edits return to Unread. Rewind, verification badges and bundle exports require Sideband signatures.
- Local previews accept `rss.xml`, `atom.xml` and `feed.xml` at `/` or `/public/`.
- XML input: UTF-8, up to 2 MB and 500 distinct entries. The reader retains up to 500 articles per XML station, subject to available storage. HTML becomes plain text. Titles, summaries and bodies are clipped to 200, 400 and 12,000 characters respectively, including any import credit. Embedded media is not fetched. Use **Open original** for the full article.

## Source layout

- `src/main.ts` and `src/bin.ts` are the library and CLI entry points. `bun run build` compiles both into `dist/` for npm.
- `src/core/` contains the protocol, bundles, clues and XML parsing. `src/publisher/` handles publishing and private state.
- `src/cli/` implements commands. `src/reader/` shares feed discovery, loading and mixtapes across readers. `src/network/` contains the browser proxy’s fetch policy and bounded response reader.
- `web/` is the reader UI, served by `server/` or embedded by `src-tauri/`. Demo stations live in `src/demo/`.
- `scripts/` builds reader assets, `tests/` holds the TypeScript tests, and `docs/` is the standalone documentation site.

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
- **Rewind:** click **Rewind** on Pixel Dispatch or any edited Sideband post. Drag the timeline to see past versions, or select a revision and click **Compare** to check it against any earlier one. **Version history** lists the edits and **Verified signature** shows the key and hash for the selected event. Times are supplied by the publisher, not independently timestamped.
- **Updated since you last read:** reopening the latest article marks that version read. Previewing a comparison does not. Edited posts return to Unread, and the reader compares them with the last version you opened. Clearing reading history also clears these markers.
- **Integrity alerts:** when a subscribed publisher changes keys, rolls back or sends conflicting history, the reader rejects that update and retains the last verified copy. A successful sync clears the alert.
- **Pirate radio:** bookmark a story, export a JSON bundle and verify it locally. Try changing a word in the file; verification should fail. This works offline in an already-open tab. A valid signature proves authorship under a particular key, not freshness or the truth of a claim.
- **Stations:** use **+** to manage follows. Press `/` to search. Read state, bookmarks and follows stay in the local reader.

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

For a custom publisher, `authorizeSigner(root, next.pin, lastVerifiedEvent)` issues a public grant. `useSigner(next.secret, grant)` binds the matching private signing key. Keep using `root.pin` for `sync`. For a nonempty log the new signer must first publish `{ type: "rotate" }` at the authorized boundary. Delegates cannot issue grants or sign `move` events. A fresh delegated log starts directly with its first post. The CLI handles these steps for `sideband()` users.

## Prototype boundaries

- The local demo generates a single Ed25519 key per station in `.cache/demo-keys.json` (ignored by Git). These are plaintext development secrets. The reader trusts the same-origin catalog on first use and pins it thereafter. If you intentionally reset demo keys, clear browser site data, too.
- `post`, `amend`, `retract` and `move` are supported by the library. `move` records a host hint; this demo never follows arbitrary URLs. The reader renders plain text and locally supplied cover art only.
- No root replacement protocol, independent fork witnesses, or offline cold start yet. An isolated reader cannot detect every split view. See `plan.md` for the larger design.
