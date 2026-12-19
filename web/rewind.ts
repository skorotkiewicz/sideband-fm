import { splitClue } from '../src/core/clue';
import { diffWordsWithSpace } from 'diff';
import { hash, type FeedEvent, type Story } from '../src/core/protocol';
import { stations as demos } from '../src/demo/stations';
import type { Signal } from './store';

export const esc = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// v1 blog posts carry art: 0 too. Only demo stations own the bundled artwork.
export function coverFor(story: Story, station: number) {
  if (story.image) return `data:${story.image.type};base64,${story.image.data}`;
  if (station < demos.length) return `/art/${story.art}.webp`;
}

// A revision number belongs to one story; an event sequence belongs to the whole station.
export function lastReadIndex(versions: FeedEvent[], seq?: number) {
  if (seq === undefined) return -1;
  return versions.findIndex((v) => v.seq === seq);
}

export function hasUpdate(versions: FeedEvent[], seq?: number) {
  return seq !== undefined && versions.at(-1)!.seq > seq;
}

export function textDiff(before: string, after: string) {
  // Avoid unbounded work on two entirely different 12,000-character articles.
  const changes = diffWordsWithSpace(before, after, { maxEditLength: 300 });
  if (!changes) return `<del>${esc(before)}</del>\n<ins>${esc(after)}</ins>`;
  return changes
    .map((part) => {
      const value = esc(part.value);
      if (part.removed) return `<del>${value}</del>`;
      if (part.added) return `<ins>${value}</ins>`;
      return value;
    })
    .join('');
}

function revisionStory(event: FeedEvent) {
  if (!('story' in event.payload)) throw new Error('Not a story revision');
  return event.payload.story;
}

function cover(story: Story, station: number) {
  const src = coverFor(story, station);
  return src ? `<img src="${src}" alt="${esc(story.image?.alt ?? '')}">` : '<span>No image</span>';
}

function metadata(story: Story) {
  const { details } = splitClue(story);
  return [
    story.topic,
    `${story.minutes} min read`,
    details && 'Hidden clue',
    details?.frequency,
    details?.hint,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function compare(before: Story, after: Story, station: number, from: number, to: number) {
  const sections: string[] = [];
  function difference(label: string, left: string, right: string) {
    if (left !== right)
      sections.push(`<h3>${label}</h3><div class="word-diff">${textDiff(left, right)}</div>`);
  }
  difference('Title', before.title, after.title);
  const a = coverFor(before, station),
    b = coverFor(after, station);
  if (a !== b) {
    sections.push(`<h3>Image ${!a ? 'added' : !b ? 'removed' : 'replaced'}</h3>
      <div class="image-diff"><figure><figcaption>Before · v${from}</figcaption>${cover(before, station)}</figure>
      <figure><figcaption>After · v${to}</figcaption>${cover(after, station)}</figure></div>`);
  }
  difference('Image description', before.image?.alt ?? '', after.image?.alt ?? '');
  if (before.summary !== before.body || after.summary !== after.body)
    difference('Summary', before.summary, after.summary);
  const left = splitClue(before),
    right = splitClue(after);
  difference('Text', left.body, right.body);
  if (left.details?.encore !== right.details?.encore) sections.push('<h3>Encore changed</h3>');
  difference('Details', metadata(before), metadata(after));
  return sections.join('') || '<p>These versions have identical content.</p>';
}

function changeLabel(versions: FeedEvent[], index: number, station: number) {
  if (!index) return 'Originally published';
  const a = revisionStory(versions[index - 1]!);
  const b = revisionStory(versions[index]!);
  const changes = [];
  if (a.title !== b.title) changes.push('Title changed');
  const left = splitClue(a),
    right = splitClue(b);
  if (left.details?.encore !== right.details?.encore) changes.push('Encore changed');
  if (left.body !== right.body) changes.push('Text edited');
  else if (a.summary !== b.summary) changes.push('Summary edited');
  const oldCover = coverFor(a, station),
    newCover = coverFor(b, station);
  if (oldCover !== newCover)
    changes.push(!oldCover ? 'Image added' : !newCover ? 'Image removed' : 'Image replaced');
  else if (a.image?.alt !== b.image?.alt) changes.push('Image description edited');
  if (metadata(a) !== metadata(b)) changes.push('Details updated');
  return changes.join(' · ') || 'No visible changes';
}

function snapshot(story: Story, station: number) {
  const { body } = splitClue(story);
  return `<div class="past-story"><h2>${esc(story.title)}</h2><small>${esc(metadata(story))}</small>
    ${coverFor(story, station) ? cover(story, station) : ''}
    ${story.summary !== body ? `<p>${esc(story.summary)}</p>` : ''}
    <div>${esc(body)}</div></div>`;
}

export function proofDetails(event: FeedEvent) {
  return `<h3>Publisher root · Ed25519</h3><code>${event.feed}</code>
    ${
      event.grant
        ? `<h3>Signing key for this revision</h3><code>${event.grant.key}</code>
    <p>Root-authorized from event #${event.grant.start} until ${new Date(event.grant.expires).toLocaleString()}.</p>`
        : '<p>Signed directly by the root key.</p>'
    }
    <h3>SHA-256 · event #${event.seq}</h3><code>${hash(event)}</code>`;
}

// Keep the range and selectors mounted while scrubbing so keyboard focus and
// touch dragging survive a redraw. All displayed revisions come from replay().
export function mountRewind(root: HTMLElement, signal: Signal, readSeq?: number) {
  const { versions, station } = signal;
  const latest = versions.length - 1;
  const lastRead = lastReadIndex(versions, readSeq);
  let selected = latest;
  let baseline = lastRead >= 0 && lastRead < latest ? lastRead : latest - 1;
  let comparing = true;
  const label = (i: number) =>
    `v${i + 1}${i === 0 ? ' · Original' : i === latest ? ' · Latest' : ''}${i === lastRead && i < latest ? ' · Last read' : ''}`;
  const options = versions.map((_, i) => `<option value="${i}">${label(i)}</option>`).join('');
  root.innerHTML = `
    <div class="time-deck">
      <div class="version-controls">
        <button data-jump="0">Original</button>
        <input aria-label="Revision timeline" type="range" min="1" max="${versions.length}" value="${versions.length}" step="1">
        <button data-jump="${latest}">Latest</button>
      </div>
      <div class="version-picker">
        <select aria-label="Selected version">${options}</select>
        <div class="switch"><button data-mode="view">View</button><button data-mode="diff">Compare</button></div>
      </div>
      <div class="version-date" aria-live="polite"></div>
    </div>
    <div class="compare-controls"><label>Compare with <select aria-label="Earlier version">${options}</select></label>
    <div><del>Removed</del> <ins>Added</ins></div></div>
    <div class="rewind-content"></div>
    <details class="revision-list"><summary>Version history · ${versions.length}</summary>
      ${versions
        .map(
          (event, i) =>
            `<button data-jump="${i}"><b>v${i + 1}</b><span>${changeLabel(versions, i, station)}</span><time>${new Date(event.time).toLocaleString()}</time></button>`,
        )
        .reverse()
        .join('')}
    </details>
    <details class="revision-proof"><summary>Verified signature</summary>
      <p>Checked against the pinned key and hash chain. Dates are supplied by the publisher.</p><div></div>
    </details>`;
  const range = root.querySelector('input')!;
  const current = root.querySelector('select')!;
  const controls = root.querySelector<HTMLElement>('.compare-controls')!;
  const earlier = controls.querySelector('select')!;
  const view = root.querySelector<HTMLButtonElement>('[data-mode=view]')!;
  const diff = root.querySelector<HTMLButtonElement>('[data-mode=diff]')!;
  function draw() {
    const event = versions[selected]!;
    const story = revisionStory(event);
    const showDiff = comparing && selected > 0;
    range.value = String(selected + 1);
    range.setAttribute('aria-valuetext', label(selected));
    current.selectedIndex = selected;
    diff.disabled = selected === 0;
    for (const [button, active] of [
      [view, !showDiff],
      [diff, showDiff],
    ] as const) {
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    }
    controls.hidden = !showDiff;
    if (showDiff) {
      for (const option of earlier.options) option.hidden = option.disabled = option.index >= selected;
      earlier.selectedIndex = baseline;
    }
    root.querySelector('.version-date')!.innerHTML =
      `<b>${selected ? 'Edited' : 'Published'}</b> · ${new Date(event.time).toLocaleString()} · Event #${event.seq}`;
    root.querySelector('.rewind-content')!.innerHTML = showDiff
      ? compare(revisionStory(versions[baseline]!), story, station, baseline + 1, selected + 1)
      : snapshot(story, station);
    root.querySelector('.revision-proof div')!.innerHTML = proofDetails(event);
  }
  function jump(index: number) {
    selected = index;
    comparing = false;
    baseline = Math.max(0, selected - 1);
    draw();
  }
  range.oninput = () => jump(range.valueAsNumber - 1);
  current.onchange = () => jump(current.selectedIndex);
  earlier.onchange = () => {
    baseline = earlier.selectedIndex;
    draw();
  };
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-jump]'))
    button.onclick = () => {
      jump(Number(button.dataset.jump));
      if (button.closest('.revision-list')) {
        range.focus({ preventScroll: true });
        root.closest('dialog')!.scrollTop = 0;
      }
    };
  view.onclick = () => {
    comparing = false;
    draw();
  };
  diff.onclick = () => {
    comparing = true;
    draw();
  };
  draw();
}
