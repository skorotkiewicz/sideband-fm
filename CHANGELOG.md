# Sideband changelog

## 0.3.1

- Ship the developer guide as the npm README. No API or protocol changes.

## 0.3.0 — Automatic Transmission

- Added `automate` to generate a GitHub Actions publisher for Pages or a site artifact, with a choice of branch and daily heartbeat.
- Added encrypted Git checkpoints, verified restoration for offline signer rotation, guarded state updates before deployment and 14-day signer expiry warnings.
- Existing local publishing commands and Wire v1 remain unchanged. Automation is opt-in. See [Git-native publishing](README.md#git-native-publishing) before enabling it.

## 0.2.0 — Command the Airwaves

- Added a guided `init`, `init --yes` for automation, and `broadcast` for config-based local builds without a TypeScript script.
- Added Clack setup and revision pickers, broadcast progress, health reports, subscription confirmation and mixtape preferences. Scripts and CI keep plain output.
- Added `verify`, `doctor` and `rewind` with revision diffs. `identity` and `rotate` still use the same publisher state.
- Added `tune` and `remix` for terminal reading with separate subscriptions, pinned checkpoints and explicit unsigned XML support.

**Upgrading:** Keep `.sideband/` and your existing keys. Continue using the library or copy your build options into `sideband.config.json`. Do not rerun `init`. No Wire v1 changes.

## 0.1.1 — Secret frequencies

- Added signed Markdown clues, optional hints and encores, and shared treasure hunts across independent publishers.
- Added permanent station removal and local Bun feed fetching to the browser reader.

## 0.1.0 — First Broadcast

- Published the [Wire v1 specification](https://sekor.eu.org/sideband-fm/) with field definitions, signing rules, key rotation and sync requirements.
- Added downloadable test vectors and browser checks for a signed post, a key rotation and an edit.
- Linked the documentation from the npm package homepage.

**Upgrading from 0.0.6:** The wire format and `sideband:v1` signing prefix are unchanged. Existing feeds, signatures and pinned keys remain valid. No migration or key rotation is required.

## 0.0.6 — Publisher identity and key rotation

- Separated the permanent publisher root from 90-day signing keys. Added `identity` and `rotate` CLI commands and signed publisher profiles.
- Added signing history to the reader and per-revision key details to Rewind. Readers reject updates from a retired signer after observing a rotation.

## 0.0.5 — RSS and Atom compatibility

- Added direct RSS 2.0 and Atom subscriptions, marked as unsigned in the reader.
- Enabled `sideband()` to import local or remote XML feeds as attributed, signed copies and track edits without duplicating entries.

## 0.0.4 — Feed discovery

- Added subscriptions by domain or blog URL through same-origin HTML discovery links and conventional manifest paths. Direct feed URLs still work.

## 0.0.3 — Rewind

- Added a revision timeline, text and image comparisons, and indicators for edits since the last read.
- Added integrity alerts that preserve the last verified copy when an update conflicts with pinned history.

## 0.0.2 — Covers and subscriptions

- Added signed PNG, JPEG and WebP covers for Markdown posts.
- Enabled subscriptions to external Sideband feeds with public-key confirmation and pinning.

## 0.0.1 — Signed Markdown publishing

- Introduced `sideband-fm init` and the `sideband()` library API for publishing Markdown as a static, signed feed.
- Added Ed25519 signatures, SHA-256 event links, incremental verification and offline story bundles.
