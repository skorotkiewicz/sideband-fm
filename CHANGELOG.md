# Sideband changelog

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
