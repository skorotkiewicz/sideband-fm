# newRSS · Sideband

**Follow a voice, not a URL.** A publisher can switch hosts without losing subscribers. A reader can catch up offline, see exactly what changed, and turn a dozen feeds into a five-minute radio show.

## Replace the rolling feed with a signed event log

1. **Tune in.** A share link carries the feed’s root public-key fingerprint and a host hint. Pin that fingerprint. For a bare URL, label the first key *unconfirmed* until the reader checks it independently.
2. **Publish.** Append `post`, `amend`, `retract`, or `move` events. Each carries a feed ID, sequence number, previous event hash, and payload. Edits reference the original post; retractions hide it without promising erasure.
3. **Catch up.** Fetch a signed head with `If-None-Match`, then request only missing events from any mirror. Verify the chain back to the saved cursor before committing the batch and cursor together. A push notification only wakes the reader; it never delivers trusted state.
4. **Rewind.** Replay verified events locally to show a post’s history, highlight corrections, or rebuild the feed offline. Keep read state private and separate from the log.

## Make tuning in fun

- **Mixtapes:** Pick a mood and a time budget. A local picker builds a finite edition from unread posts, with one wildcard from a neglected feed. No tracking or infinite scroll.
- **Secret frequencies:** Publishers hide optional bonus tracks in linked posts. Collect three clues across independent feeds to reveal a local encore. Puzzles are data, never executable code or access controls.
- **Pirate radio:** Pass a friend an offline bundle of favorite posts with verification proofs. Show whose keys they already trust. Never auto-subscribe or export reading history.

## Security rules

- **Identity:** Use Ed25519 over domain-separated canonical JSON (RFC 8785) and SHA-256 event hashes. An offline root authorizes short-lived publishing keys. Require root approval for host moves and key rotation.
- **Continuity:** Reject expired heads, rollbacks, gaps, and conflicting history. Preserve the last good view and flag observed forks. A lone reader cannot detect every split view.
- **Hostile input:** Cap decompressed bytes, nesting, and batch size. Render typed text blocks only. No raw HTML, scripts, or automatic remote media. For server fetches, allow HTTPS only, block non-public destinations at connection time, and recheck every redirect.
- **Legacy feeds:** Import RSS/Atom with DTDs and external entities disabled. Label imports *unsigned*; never silently downgrade a pinned feed.

## Ship in three cuts · Bun + TypeScript

1. **Core:** Export `publish`, `verify`, and `replay` from `index.ts`. Add fixed signature vectors and tamper tests with `bun test`.
2. **Sync:** Add `sync`, local storage, and the legacy adapter. Prove 10 new events after 10,000 require only the head and 10 events. A corrupt final event must leave the cursor untouched.
3. **Play:** Ship a CLI demo: build a five-minute mixtape, unlock an encore, then verify a shared bundle in airplane mode.
