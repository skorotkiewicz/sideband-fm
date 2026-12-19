<p align="center">
  <img src="https://raw.githubusercontent.com/skorotkiewicz/sideband-fm/main/docs/icon.svg" width="80" height="80" alt="">
</p>
<h1 align="center">Sideband FM</h1>
<p align="center"><strong>Follow a voice, not a URL.</strong></p>
<p align="center">
  <a href="https://www.npmjs.com/package/sideband-fm"><img alt="npm version" src="https://img.shields.io/npm/v/sideband-fm?style=flat-square&amp;labelColor=1b1a1d&amp;color=c4b5fc"></a>
  <a href="https://bun.sh/"><img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun-ffda53?style=flat-square&amp;labelColor=1b1a1d"></a>
  <a href="https://sekor.eu.org/sideband-fm/#signing"><img alt="Wire v1" src="https://img.shields.io/badge/wire-v1-a6dbbb?style=flat-square&amp;labelColor=1b1a1d"></a>
  <a href="https://github.com/skorotkiewicz/sideband-fm/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-ffb790?style=flat-square&amp;labelColor=1b1a1d"></a>
</p>
<p align="center">
  <a href="https://sekor.eu.org/sideband-fm/">Documentation</a> ·
  <a href="https://github.com/skorotkiewicz/sideband-fm/blob/main/README-dev.md">Developer guide</a> ·
  <a href="https://github.com/skorotkiewicz/sideband-fm/blob/main/CHANGELOG.md">Changelog</a>
</p>

Sideband FM is a signed alternative to RSS. Publish Markdown posts as three static files. Readers can pin your public key, verify each post, and **rewind an edit** to see exactly what changed. You can also follow RSS and Atom feeds, clearly labeled as unsigned.

![Sideband web reader showing a Daily Mixtape, demo stations, one collected clue, and a saved Pixel Dispatch story with two revisions](https://raw.githubusercontent.com/skorotkiewicz/sideband-fm/main/docs/reader.webp)

## Quick start

### Try the reader

Install [Bun](https://bun.sh/), then run the demo locally. No account or signing key needed.

```sh
git clone https://github.com/skorotkiewicz/sideband-fm.git
cd sideband-fm
bun install
bun start
```

Open [localhost:3000](http://localhost:3000). Start with **Daily Mixtape** for a timed reading list, or try these two shortcuts:

- **See an edit:** On the Pixel Dispatch story, click **Rewind → Compare** to see the original headline.
- **Unlock a secret frequency:** Read the shortwave radio, forest floor, and solar sail stories. Then open **Secret frequency** in the sidebar.

To follow your own feeds, choose **Stations → +** and paste a blog or feed URL. For signed stations, compare the public key with one the publisher shared independently before you trust it.

### Publish your first station

Start in a **new directory outside your web root**. You only need Bun and the published CLI, not a clone of this repository.

```sh
mkdir my-station && cd my-station
bun add sideband-fm@latest
bunx sideband-fm init --yes
mkdir posts
printf '# First transmission\n\nHello from my station!\n' > posts/hello.md
bunx sideband-fm broadcast
bunx sideband-fm verify

bunx dirjet -p 3001 ./public
# Serving ./public
# http://127.0.0.1:3001
# add to sideband: `http://127.0.0.1:3001/sideband/feed.json` 
#                  or simply: `127.0.0.1:3001`
```

Edit `posts/hello.md` and run `broadcast` again. The edit becomes a signed revision. Run `bunx sideband-fm rewind hello.md --diff` to compare the two versions.

**Keep `.sideband/` private.** Back it up, move `.sideband/secret` offline, and never commit or serve that directory.

`broadcast` builds locally. Upload `feed.json`, `head.json`, and `events.json` from `public/sideband/` together. Share the URL of `feed.json` and publish your public root key through a trusted channel. Rebuild and redeploy before the signed checkpoint expires (at most seven days), even if nothing changed.

### Publish with GitHub Actions

Run `bunx sideband-fm automate` in a blog with an existing Sideband identity. Follow the [one-time setup](README-dev.md#git-native-publishing) to protect the delegated signer and seed encrypted history. Push a post to publish it; the daily check renews the signed checkpoint between posts. Choose **GitHub Pages** for a static `public/` site or **artifact** for an existing deployment pipeline. The root key stays offline.

### Feed discovery

```html
<link rel="alternate" type="application/vnd.sideband+json"
      href="/sideband/feed.json">
```

See the [developer guide](https://github.com/skorotkiewicz/sideband-fm/blob/main/README-dev.md) for the TypeScript API, RSS and Atom imports, key rotation, and the Linux desktop reader.
