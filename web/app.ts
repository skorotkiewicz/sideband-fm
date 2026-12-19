import {
  type IconNode,
  Search,
  Radio,
  Bookmark,
  History,
  RadioTower,
  Plus,
  Flower,
  Orbit,
  MountainSnow,
  Disc3,
  Moon,
  Menu,
  X,
  RefreshCw,
  SlidersHorizontal,
  Play,
  Shuffle,
  Clock3,
  Sun,
  BadgeCheck,
  ShieldCheck,
  ArrowRight,
  ArrowLeft,
  Check,
  LockKeyhole,
  Download,
  Upload,
  BookOpen,
  Fingerprint,
  Headphones,
  AudioLines,
  Diamond,
  ChevronRight,
  CassetteTape,
  ListFilter,
  RotateCcw,
  CircleCheck,
  BookmarkCheck,
  Rewind,
  ShieldAlert,
  Trash2,
} from 'lucide';
import { splitClue } from '../clue';
import { transport } from './transport';
import { feedUrl, PreviewPaused } from './feed';
import { bundle, openBundle } from '../bundle';
import {
  integrityWarnings,
  pinnedStation,
  preview,
  refresh,
  removeStation,
  restore,
  signals,
  stationIdentity,
  stationSource,
  stations,
  type Signal,
} from './store';
import { frequencies, huntId, type Hunt } from './hunts';
import { mixtape } from './mix';
import { esc, hasUpdate, mountRewind, proofDetails } from './rewind';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const input = $<HTMLInputElement>('#search input');
const dialog = $<HTMLDialogElement>('dialog');
const icons = {
  search: Search,
  home: Radio,
  saved: Bookmark,
  history: History,
  bundles: RadioTower,
  plus: Plus,
  menu: Menu,
  x: X,
  refresh: RefreshCw,
  sliders: SlidersHorizontal,
  play: Play,
  shuffle: Shuffle,
  clock: Clock3,
  sun: Sun,
  badge: BadgeCheck,
  shield: ShieldCheck,
  next: ArrowRight,
  prev: ArrowLeft,
  check: Check,
  lock: LockKeyhole,
  down: Download,
  upload: Upload,
  read: BookOpen,
  print: Fingerprint,
  headphones: Headphones,
  bars: AudioLines,
  gem: Diamond,
  chevron: ChevronRight,
  tape: CassetteTape,
  filter: ListFilter,
  reset: RotateCcw,
  done: CircleCheck,
  marked: BookmarkCheck,
  rewind: Rewind,
  warning: ShieldAlert,
  trash: Trash2,
};
type Icon = keyof typeof icons;
function svg(nodes: IconNode, size: number, name: string) {
  return `<svg class="i ${name}" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${nodes
    .map(
      ([tag, attr]) =>
        `<${tag} ${Object.entries(attr)
          .map(([k, v]) => `${k}="${v}"`)
          .join(' ')}/>`,
    )
    .join('')}</svg>`;
}
const icon = (name: Icon, size = 20) => svg(icons[name], size, name);
const glyphs = [Radio, null, MountainSnow, Flower, Orbit, Disc3, Moon];
function stationIcon(i: number) {
  const glyph = i < glyphs.length ? glyphs[i] : RadioTower;
  return `<span class="station-icon s${i}">${glyph ? svg(glyph, 18, '') : `<svg width="19" height="19" viewBox="0 0 13 13" fill="currentColor"><path fill-rule="evenodd" d="M3 1h1v1H3zm6 0h1v1H9zM4 2h1v1H4zm4 0h1v1H8zM3 3h7v1h1v1h1v1h1v4h-2V8h-1v3H8v-1H5v1H3V8H2v2H0V6h1V5h1V4h1zm0 2v2h2V5zm5 0v2h2V5zM1 11h2v1H1zm9 0h2v1h-2z"/></svg>`}</span>`;
}
const action = (id: string, label: string, cls = '') =>
  `<button class="${cls}" data-action="${id}">${label}</button>`;
const tool = (id: string, label: string, name: Icon, size = 19, cls = '') =>
  `<button class="icon ${cls}" data-action="${id}" title="${label}" aria-label="${label}">${icon(name, size)}</button>`;
const close = tool('close', 'Close', 'x', 22, 'close');
const pages = { home: 'All signals', saved: 'Saved', history: 'Reading history', bundles: 'Pirate radio' };
const topics = ['Any', 'Culture', 'Tech', 'Nature', 'Design'];
const storage = transport.storage ?? localStorage;
const read = <T>(key: string, fallback: T): T => JSON.parse(storage.getItem(key) ?? 'null') ?? fallback;
const write = (key: string, value: unknown) => storage.setItem(key, JSON.stringify(value));
let following = read('following', transport.showDemos ? [0, 1, 2, 3, 4] : []).filter(
  (i) => stations[i] !== undefined,
);
let history = read<string[]>('history', []);
let readRevisions = read<Record<string, number>>('readRevisions', {});
const revision = (s: Signal) => s.unsigned?.revision ?? s.versions.at(-1)!.seq;
const updated = (s: Signal) =>
  s.unsigned ? revision(s) > (readRevisions[s.id] ?? Infinity) : hasUpdate(s.versions, readRevisions[s.id]);
const needsReading = (s: Signal) => !history.includes(s.id) || updated(s);
let saved = read<string[]>('saved', []);
let items: Signal[] = [],
  mix: Signal[] = [];
let page = 'home',
  unread = false,
  topic = 'Any',
  oldest = false,
  reading = '',
  track = -1;
let budget = read('budget', 10),
  mood = read('mood', 'Any');
let syncing = false,
  status = 'Syncing';
const followed = () => items.filter((s) => following.includes(s.station));
const find = (id: string) => items.find((s) => s.id === id)!;
let tuned = '';
let hunts = frequencies(items, history, readRevisions, transport.showDemos);
function huntName(id: string) {
  if (id === 'demo') return 'Sideband demo';
  if (id.startsWith('shared:')) return '#' + id.slice(7);
  return stations[Number(id.slice(5))]!;
}
const minutes = (m: Signal[]) => m.reduce((n, s) => n + s.minutes, 0);
const date = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
let timer: ReturnType<typeof setTimeout>;
function toast(message: string) {
  clearTimeout(timer);
  (dialog.open ? dialog : document.body).append($('#toast'));
  $('#toast').textContent = message;
  $('#toast').classList.add('visible');
  timer = setTimeout(() => $('#toast').classList.remove('visible'), 3200);
}
function age(time: number) {
  const diff = Math.max(1, Math.floor((Date.now() - time) / 60_000));
  return (
    (diff < 60 ? `${diff}m` : diff < 1440 ? `${Math.floor(diff / 60)}h` : `${Math.floor(diff / 1440)}d`) +
    ' ago'
  );
}
function renderSide() {
  const chosen = (id: string) => (!input.value && id === page ? 'nav-item active' : 'nav-item');
  const count = (arr: Signal[]) => arr.filter(needsReading).length || '';
  hunts = frequencies(items, history, readRevisions, transport.showDemos);
  if (!hunts.has(tuned)) {
    const clues = new Map(items.filter((s) => s.clue).map((s) => [s.id, huntId(s)]));
    const latest = history.find((id) => clues.has(id));
    tuned = (latest && clues.get(latest)) || hunts.keys().next().value || '';
  }
  const collected = hunts.get(tuned)?.count ?? 0;
  $('aside').innerHTML = `
    <nav aria-label="Library">
      <h3>Library</h3>
      ${Object.entries(pages)
        .map(([id, label]) =>
          action(
            id,
            `${icon(id as Icon, 21)}${label}${id === 'home' ? `<span class="count">${count(followed())}</span>` : ''}`,
            chosen(id),
          ),
        )
        .join('')}
    </nav>
    <nav aria-label="Stations" id="stations">
      <h3>Stations ${tool('stations', 'Manage stations', 'plus', 20)}</h3>
      ${following.map((i) => action(`station:${i}`, `${stationIcon(i)}<span class="station-name">${esc(stations[i]!)}</span><span class="count">${count(items.filter((s) => s.station === i))}</span>`, chosen(`station:${i}`))).join('')}
      ${!following.length ? action('stations', 'Find stations', 'nav-item') : ''}
    </nav>
    ${
      hunts.size
        ? `<button class="secret" data-action="secret">
      <span class="secret-top">${icon('gem', 19)}Secret frequency</span>
      ${hunts.size > 1 ? `<small>${esc(huntName(tuned))} · ${hunts.size} hunts</small>` : ''}
      <span class="progress">${[1, 2, 3].map((n) => `<i class="${collected >= n ? 'filled' : ''}"></i>`).join('')}</span>
      <span>${collected < 3 ? `${collected} of 3 clues collected ${icon('lock', 14)}` : `Encore unlocked ${icon('next', 16)}`}</span>
    </button>`
        : ''
    }`;
}
function renderHero() {
  if (!mix.length) return '';
  return `<section class="hero">
    <img class="tape-art" src="/tape.svg" alt="">
    <div class="hero-content"><div class="date">${icon('sun', 19)}${date}</div>
      <h1>Daily Mixtape</h1>
      <p>${mix.length} signal${mix.length === 1 ? '' : 's'} <b>·</b> ${minutes(mix)} min read</p>
      <div class="actions">
        ${action('track:0', icon('play', 16) + 'Start reading', 'primary')}
        ${action('remix', icon('shuffle', 17) + 'Remix', 'secondary')}
      </div>
    </div>
  </section>`;
}
function byline(s: Signal) {
  const badge = s.unsigned
    ? `<small class="unsigned">${esc(s.unsigned.format)} · Unsigned</small>`
    : tool('proof:' + s.id, 'Inspect verified signature', 'badge', 17);
  return `<div class="byline">${action(`station:${s.station}`, `${stationIcon(s.station)}<span class="station-name">${esc(stations[s.station]!)}</span>`)}${badge}<span>·</span><time>${age(s.time)}</time></div>`;
}
function bookmark(s: Signal) {
  const on = saved.includes(s.id);
  return tool(
    'save:' + s.id,
    on ? 'Remove from saved' : 'Save signal',
    'saved',
    22,
    'save ' + (on ? 'on' : ''),
  );
}
function card(s: Signal) {
  const open = 'open:' + s.id;
  const changes =
    s.versions.length > 1
      ? action(
          `proof:${s.id}`,
          `${icon('rewind', 14)}${updated(s) ? 'Updated · See changes' : `Rewind · ${s.versions.length} versions`}`,
          `rewind-link ${updated(s) ? 'updated' : ''}`,
        )
      : updated(s)
        ? '<b>Updated</b>'
        : '';
  return `<article class="card ${!needsReading(s) ? 'seen' : ''}">
    ${s.cover ? `<button class="cover" data-action="${open}" aria-label="Open ${esc(s.title)}"><img src="${s.cover}" alt="${esc(s.image?.alt ?? '')}"></button>` : ''}
    <div class="details">
      ${byline(s)}
      <button class="copy" data-action="${open}"><strong>${esc(s.title)}</strong><span>${esc(s.summary)}</span></button>
      <div class="meta">${icon('clock', 14)}${s.minutes} min read <span>·</span> ${s.topic}${!needsReading(s) ? `<span>·</span>${icon('check', 15)} Read` : ''}${changes}</div>
    </div>${bookmark(s)}
  </article>`;
}
function render() {
  const welcome = !transport.showDemos && !stations.some((name) => name !== undefined);
  document.body.classList.toggle('onboarding', welcome);
  if (welcome) {
    $('aside').replaceChildren();
    if (!$('#welcome')) showWelcome();
    return;
  }
  renderSide();
  const query = input.value.toLowerCase().trim();
  const isHome = page === 'home' && !query;
  let title = 'Latest signals',
    rows = followed();
  if (query) title = 'Search results';
  else if (page === 'saved') {
    title = 'Saved';
    rows = items.filter((s) => saved.includes(s.id));
  } else if (page === 'history') {
    title = 'Reading history';
    rows = history.map(find).filter(Boolean);
  } else if (page.startsWith('station:')) {
    const i = Number(page.split(':')[1]);
    title = stations[i]!;
    rows = items.filter((s) => s.station === i);
  }
  rows = rows.filter(
    (s) =>
      (!unread || needsReading(s)) &&
      (topic === 'Any' || s.topic === topic) &&
      [s.title, s.summary, stations[s.station]!, s.body, s.topic].join(' ').toLowerCase().includes(query),
  );
  if (oldest) rows.reverse();
  const filtered = topic !== 'Any' || oldest;
  const warnings = [...integrityWarnings]
    .filter(([i]) => following.includes(i))
    .map(
      ([i, reason]) =>
        `<div class="integrity-alert" role="alert">${icon('warning', 22)}<div><strong>${esc(stations[i]!)} · Update rejected</strong><br>${esc(reason)} Showing the last verified copy.</div></div>`,
    )
    .join('');
  $('#content').innerHTML = `${warnings}${isHome ? renderHero() : ''}
    <div class="section-title">
      <h2>${esc(title)}</h2>
      <div class="controls">
        ${page === 'history' && !query ? '' : `<div class="switch">${action('all', 'All', !unread ? 'selected' : '')}${action('unread', 'Unread', unread ? 'selected' : '')}</div>`}
        ${tool('filters', 'Filter and sort', 'sliders', 18, filtered ? 'set' : '')}
      </div>
    </div>
    ${filtered ? action('clearfilters', `${topic === 'Any' ? 'All topics' : topic} · ${oldest ? 'Oldest first' : 'Newest first'} ${icon('x', 15)}`, 'chip') : ''}
    ${
      rows.map(card).join('') ||
      `<div class="empty">${icon('bars', 36)}<h2>${syncing ? 'Checking signals…' : query || filtered ? 'No matching signals' : unread ? 'You’re caught up' : page === 'saved' ? 'No saved signals yet' : page === 'history' ? 'Nothing read yet' : 'No signals yet'}</h2>
    ${!syncing ? action('home', 'Back to all signals', 'secondary') : ''}</div>`
    }`;
}
function navigate(to: string) {
  page = to;
  input.value = '';
  unread = false;
  topic = 'Any';
  oldest = false;
  document.body.classList.remove('show');
  dialog.close();
  render();
  window.scrollTo(0, 0);
}
function modal(title: string, body: string, symbol: Icon) {
  document.body.append($('#toast'));
  dialog.className = 'panel';
  dialog.innerHTML = `${close}<h2 id="dialog-title">${icon(symbol, 24)}${title}</h2>${body}`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function publisherIdentity(station: number) {
  const snapshot = stationIdentity(station);
  if (!snapshot) return;
  const { head, log } = snapshot;
  const periods = log.filter((e) => e.seq === 1 || e.payload.type === 'rotate').reverse();
  modal(
    'Publisher identity',
    `<p><b>${esc(stations[station]!)}</b>${head.profile ? ' · Signed profile' : ' · Station label'}</p>
     ${head.profile?.url ? `<code>${esc(head.profile.url)}</code>` : ''}
     <h3>Pinned root · Ed25519</h3><code>${head.feed}</code>
     <p>The root stays the same when the publishing key changes.</p>
     <h3>Signing history</h3>
     ${periods
       .map(
         (
           e,
           i,
         ) => `<details ${i === 0 ? 'open' : ''}><summary>Event #${e.seq} · ${i ? 'Replaced' : head.grant && head.grant.expires <= Date.now() ? 'Expired' : 'Current'}${e.grant ? '' : ' · Direct root'}</summary>
      <code>${e.grant?.key ?? e.feed}</code>${e.grant ? `<p>Authorized ${new Date(e.grant.issued).toLocaleString()} – ${new Date(e.grant.expires).toLocaleString()}</p>` : ''}</details>`,
       )
       .join('')}
     ${action('stations', 'Back to stations', 'secondary wide')}`,
    'print',
  );
}

function confirmRemoval(i: number) {
  const source = stationSource(i);
  if (!source) return;
  modal(
    'Remove station?',
    `<p><b>${esc(stations[i]!)}</b></p><code>${esc(source.url)}</code>
     <p>This permanently deletes this station’s cached articles, bookmarks and reading history from this reader.</p>
     ${'pin' in source ? '<p>Its pinned publisher key and verified history will also be forgotten. Confirm the key again if you resubscribe.</p>' : ''}
     ${action('stations', 'Cancel', 'secondary wide')}
     ${action('forget:' + i, icon('trash', 17) + 'Remove permanently', 'primary wide danger')}`,
    'trash',
  );
  $<HTMLButtonElement>('dialog [data-action="stations"]').focus();
}

function showWelcome() {
  $('#content').innerHTML = `<section id="welcome" aria-labelledby="welcome-title">
    <div class="welcome-art">
      <div class="date">${icon('home', 19)} Sideband Desktop</div>
      <h1 id="welcome-title">Your frequency<br>starts here.</h1>
      <img src="/tower.svg" alt="">
    </div>
    <div class="welcome-form">
      <h2>Tune in to your first station</h2>
      <p>Enter a blog address or a direct feed link. You’ll see the station details before subscribing.</p>
      ${stationForm(true)}
      <small>${icon('lock', 15)} Your library stays on this device.</small>
    </div>
  </section>`;
  bindStationForm(true);
}

function stationForm(first = false) {
  return `<form id="add-station">
    <label for="station-url">Blog, Sideband, RSS or Atom URL</label>
    <input id="station-url" type="text" inputmode="url" spellcheck="false" autocapitalize="none" placeholder="example.com or a feed URL" required maxlength="2048" autocomplete="off" />
    <button class="primary wide" type="submit">${first ? icon('plus', 17) + 'Add station' : icon('search', 17) + 'Check feed'}</button>
    <div id="feed-status" role="status"></div>
  </form>`;
}

function stationManager() {
  if ($('#welcome')) {
    dialog.close();
    $('#station-url').focus();
    return;
  }
  modal(
    'Tune in',
    `${stationForm()}
    <h3>Stations</h3>` +
      stations
        .map((name, i) => {
          if (name === undefined) return '';
          const on = following.includes(i);
          const source = stationSource(i);
          return `<div class="selection${source ? ' added' : ''}">
            ${stationIcon(i)}<span class="station-name">${esc(name)}</span>
            <div class="station-tools">
              ${stationIdentity(i) ? tool('identity:' + i, 'Publisher identity', 'print', 18, 'identity') : ''}
              ${source ? tool('remove:' + i, `Remove ${esc(name)}`, 'trash', 17, 'remove') : ''}
              ${action('follow:' + i, on ? icon('check', 16) + 'Following' : '+ Follow', on ? 'secondary' : 'primary')}
            </div>
          </div>`;
        })
        .join(''),
    'home',
  );
  bindStationForm();
}

function bindStationForm(first = false) {
  const form = $<HTMLFormElement>('#add-station');
  const field = $<HTMLInputElement>('#station-url');
  const verify = $<HTMLButtonElement>('#add-station button');
  const feedback = $('#feed-status');
  field.oninput = () => {
    feedback.textContent = '';
    try {
      field.value = feedUrl(field.value);
    } catch {
      /* Still typing. */
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    verify.disabled = field.disabled = true;
    feedback.textContent = 'Checking the feed…';
    try {
      const result = await preview(field.value);
      if (!form.isConnected || (first ? dialog.open : !dialog.open)) return;
      const { source, count } = result;
      const legacy = 'format' in source;
      const head = 'head' in result ? result.head : undefined;
      const trust = legacy
        ? `<h3>${esc(source.format)} · Unsigned feed</h3><p>This feed has no Sideband signature. The reader cannot verify its publisher or history.</p>`
        : `<h3>Publisher root · ${pinnedStation(source.pin) < 0 ? 'Unconfirmed' : 'Pinned'}</h3><code>${source.pin}</code>
        <p>Compare this root with the publisher’s before subscribing. Only root-authorized keys can sign updates.</p>
        ${head?.profile?.url ? `<h3>Signed website claim</h3><code>${esc(head.profile.url)}</code>` : ''}
        ${head?.grant ? `<h3>Current publishing key</h3><code>${head.grant.key}</code><p>Authorized until ${new Date(head.grant.expires).toLocaleDateString()}.</p>` : ''}`;
      modal(
        'Confirm station',
        `<p><b>${esc(source.name)}</b> · ${count} ${legacy ? '' : 'verified '}post${count === 1 ? '' : 's'}</p>
        <code>${esc(source.url)}</code>${trust}
        <button class="primary wide" id="subscribe">${icon('plus', 17)}Subscribe</button>
        ${action('stations', 'Back', 'secondary wide')}`,
        legacy ? 'home' : 'shield',
      );
      $('#subscribe').onclick = () => {
        try {
          const i = result.subscribe();
          if (!following.includes(i)) following = [...following, i];
          write('following', following);
          items = signals();
          remix();
          navigate(`station:${i}`);
        } catch {
          toast('Could not save this feed. Check local storage and try again.');
        }
      };
    } catch (error) {
      feedback.textContent =
        error instanceof TypeError
          ? 'Cannot reach the feed. Check the URL and your connection.'
          : error instanceof Error && error.message.length < 120
            ? error.message
            : 'Feed verification failed.';
    } finally {
      verify.disabled = field.disabled = false;
    }
  };
}
function select(label: string, id: string, options: string[], value: string) {
  return `<label class="field">${label}<select id="${id}">${options.map((o) => `<option ${o === value ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
}
function remix(shuffle = false) {
  const seen = history.filter((id) => {
    const s = find(id);
    return s && !updated(s);
  });
  mix = mixtape(followed(), seen, budget, mood, shuffle);
}
function showMix() {
  modal(
    'Remix your tape',
    `<p>Choose a time limit and a favorite topic. We’ll leave room for one wildcard station.</p>
    ${select('Time budget', 'budget', ['5 min', '10 min', '15 min'], budget + ' min')}${select('Favor a topic', 'mood', topics, mood)}
    ${action('shuffle', icon('shuffle', 18) + 'Make a new mix', 'primary wide')}`,
    'tape',
  );
}
function proof(s: Signal, previous?: number) {
  if (s.unsigned) return;
  const last = s.versions.at(-1)!;
  const resume = action(`resume:${s.id}`, 'Read latest ' + icon('next', 16), 'primary wide');
  if (s.versions.length > 1) {
    modal(
      'Rewind',
      `<div class="rewind-title">${esc(stations[s.station]!)} · ${esc(s.title)}</div>
      <div id="timeline"></div>${resume}`,
      'rewind',
    );
    dialog.classList.add('rewind-panel');
    mountRewind($('#timeline'), s, previous ?? readRevisions[s.id]);
    return;
  }
  modal(
    'Verified signal',
    `<p>Verified under the pinned root for <b>${esc(stations[s.station]!)}</b>. The signature and hash chain were checked on this device.</p>
    ${proofDetails(last)}
    <h3>Version history</h3><p class="version"><b>Published</b> · ${new Date(last.time).toLocaleString()}<br>${esc(s.title)}</p>
    ${resume}`,
    'shield',
  );
}
function article(s: Signal, index = -1) {
  const previous = !s.unsigned && updated(s) ? readRevisions[s.id] : undefined;
  readRevisions[s.id] = revision(s);
  write('readRevisions', readRevisions);
  reading = s.id;
  track = index;
  const id = huntId(s);
  const before = id ? (hunts.get(id)?.count ?? 0) : 0;
  if (id) tuned = id;
  history = [s.id, ...history.filter((id) => id !== s.id)];
  write('history', history);
  render();
  document.body.append($('#toast'));
  const collected = hunts.get(tuned)?.count ?? 0;
  dialog.className = 'reader';
  dialog.innerHTML = `<div class="reader-top">${index < 0 ? byline(s) : `<b>${icon('tape')} Daily Mixtape · ${index + 1} / ${mix.length}</b>`}${bookmark(s)}${close}</div>
    ${s.cover ? `<img class="reader-art" src="${s.cover}" alt="${esc(s.image?.alt ?? '')}">` : ''}
    <section>${index >= 0 ? byline(s) : ''}<h1 id="dialog-title">${esc(s.title)}</h1>
      ${s.unsigned?.author ? `<p>By ${esc(s.unsigned.author)}</p>` : ''}
      ${previous ? action(`proof:${s.id}:${previous}`, icon('rewind', 16) + 'Updated since you last read · See changes', 'rewind-link updated') : ''}
      ${!s.body.replace(/\s+/g, ' ').startsWith(s.summary) ? `<p class="summary">${esc(s.summary)}</p>` : ''}
      ${esc(s.body)
        .split('\n\n')
        .map((p) => `<p>${p}</p>`)
        .join('')}
      ${id ? action('secret', `${icon('gem', 18)}Clue collected · ${collected} of 3 ${icon('chevron', 17)}`, 'chip') : ''}
      <div class="actions bottom">
      ${s.unsigned ? (s.unsigned.link ? `<a class="secondary original" href="${esc(s.unsigned.link)}" target="_blank" rel="noopener noreferrer">Open original ${icon('next', 16)}</a>` : '') : action(`proof:${s.id}:${previous ?? ''}`, s.versions.length > 1 ? icon('rewind', 17) + 'Rewind' : icon('shield', 17) + 'Verified', 'secondary')}
      ${index < 0 ? action('close', 'Done ' + icon('check', 17), 'primary') : `${index ? tool('track:' + (index - 1), 'Previous signal', 'prev') : ''}${index + 1 < mix.length ? action('track:' + (index + 1), 'Next ' + icon('next', 17), 'primary') : action('finish', 'Finish mix', 'primary')}`}
      </div>
    </section>`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  if (id && collected > before)
    toast(collected === 3 ? 'Secret frequency unlocked!' : `Clue found! ${collected} of 3`);
}
const demoHints = new Map([
  [0, 'A voice in the static'],
  [2, 'Under the leaves'],
  [4, 'Sunlight for fuel'],
]);

function huntPanel(hunt: Hunt) {
  const slots = [...hunt.slots.values()];
  if (hunt.count === 3) {
    if (hunt.id === 'demo')
      return `<p>You unlocked the encore: a tiny story from the other side of the dial.</p>
      <img class="bonus" alt="" src="/art/11.webp"><h2>The station between stations</h2><p>Every night at 2:17 the old receiver played a minute of birdsong. We followed the signal to an empty greenhouse, where a microphone was wired to a timer. On the wall someone had taped a note: “For the night shift, so they get a little morning too.”</p>`;
    const rewards = slots.filter(({ found, signal }) => found && signal.details?.encore);
    return (
      `<h3>Encore unlocked · 3 of 3</h3>` +
      (rewards.length
        ? rewards
            .map(
              ({ signal }) =>
                `<div class="encore"><b>${esc(stations[signal.station]!)} · ${esc(signal.title)}</b><p>${esc(signal.details!.encore!)}</p></div>`,
            )
            .join('')
        : `<h2>The midnight operator</h2><p>Three lights blinked on the silent switchboard. The operator turned up the volume. “We heard you,” said a voice from a star that had gone dark a hundred years ago.</p>`)
    );
  }
  const solo = hunt.id.startsWith('solo:');
  const guide = solo
    ? 'Find three different posts on this station.'
    : 'Find one clue from each of three different publishers.';
  const hints = slots
    .map(({ signal, found }) => {
      const hint = hunt.id === 'demo' ? demoHints.get(signal.station) : signal.details?.hint;
      return action(
        `station:${signal.station}`,
        `${stationIcon(signal.station)}<span>${esc(hint || signal.title)}<small>${esc(stations[signal.station]!)}</small></span>${icon(found ? 'done' : 'chevron', 18)}`,
        'selection hunt-hint' + (found ? ' found' : ''),
      );
    })
    .join('');
  const missing = 3 - slots.length;
  const waiting =
    missing > 0
      ? `<p>Waiting for ${missing} more ${solo ? 'post' : 'publisher'}${missing === 1 ? '' : 's'} on this frequency.</p>`
      : '';
  return `<p>${guide} Open a story to collect its clue.</p><h3>${hunt.count} of 3 clues collected</h3>${hints}${waiting}`;
}

function secret() {
  const picker =
    hunts.size > 1
      ? `<label class="frequency-picker">Choose a hunt<select id="frequency">
    ${[...hunts.values()].map(({ id, count }) => `<option value="${id}" ${tuned === id ? 'selected' : ''}>${esc(huntName(id))} · ${count}/3</option>`).join('')}
  </select></label>`
      : '';
  modal('Secret frequency', picker + huntPanel(hunts.get(tuned)!), 'gem');
  if (picker)
    $<HTMLSelectElement>('#frequency').onchange = () => {
      tuned = selection('#frequency');
      renderSide();
      secret();
      $('#frequency').focus();
    };
}
const exportable = () => saved.map(find).filter((s) => s && !s.unsigned);
function pirate() {
  const count = exportable().length;
  modal(
    'Pirate radio',
    `<p>Share saved Sideband signals with their signed revisions. Unsigned RSS and Atom articles and reading history are excluded.</p>
    ${count ? action('download', `${icon('down', 18)}Export ${count} saved signal${count === 1 ? '' : 's'}`, 'primary wide') : '<p>Bookmark a signed signal to enable export.</p>'}
    <label class="secondary wide">${icon('upload', 18)}Verify a bundle<input type="file" accept=".json" id="file"></label>`,
    'bundles',
  );
  $('#file').onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw Error();
      const stories = openBundle(await file.text(), (pin) => stationIdentity(pinnedStation(pin))?.log);
      modal(
        'Signatures valid',
        `<p>Standalone signature checks only. Conflicts with local history are rejected, but freshness is unknown.</p>` +
          stories
            .map((s) => {
              const i = pinnedStation(s.pin);
              return `<details><summary>${esc(s.title)}</summary><b>${i < 0 ? 'Unknown publisher' : esc(stations[i]!) + ' · pinned'}</b><code>${s.pin}</code><p>${esc(splitClue(s).body)}</p></details>`;
            })
            .join(''),
        'shield',
      );
    } catch {
      modal(
        'Bundle rejected',
        '<p>Invalid bundle or conflict with local history. Nothing was imported.</p>',
        'lock',
      );
    }
  };
}
function syncStatus() {
  $('#sync').innerHTML = `<i></i><span>${status}</span>${icon('refresh', 17)}`;
  $('#sync').className = syncing ? 'busy' : status === 'Synced' ? '' : 'warning';
}
async function update(initial = false) {
  if (syncing) return;
  syncing = true;
  status = 'Syncing';
  syncStatus();
  try {
    if (initial) {
      await restore();
      items = signals();
      // Migrate old ID-only reading history from the cached copy, before network sync.
      for (const s of items) if (history.includes(s.id)) readRevisions[s.id] ??= revision(s);
      write('readRevisions', readRevisions);
      if (items.length) {
        remix();
        render();
      }
    }
    const n = await refresh(following);
    status = 'Synced';
    if (!initial) toast(n ? `${n} station update${n === 1 ? '' : 's'}` : 'All stations up to date');
  } catch (e) {
    if (e instanceof PreviewPaused) {
      status = 'Preview paused';
      if (!initial) toast(e.message);
    } else {
      status = e instanceof TypeError ? 'Offline' : 'Sync failed';
      toast(status === 'Offline' ? 'Offline · showing cached signals' : 'Sync failed · kept cached signals');
      console.error(e);
    }
  } finally {
    syncing = false;
    syncStatus();
    items = signals();
    if (!mix.length || !dialog.open) remix();
    render();
  }
}
const selection = (id: string) => $<HTMLSelectElement>(id).value;
document.addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-action]');
  if (!button) return;
  const id = button.dataset.action!;
  const [cmd, arg = '', previous] = id.split(':');
  switch (cmd) {
    case 'menu':
      document.body.classList.toggle('show');
      break;
    case 'close':
      dialog.close();
      break;
    case 'home':
    case 'station':
    case 'saved':
    case 'history':
      navigate(id);
      break;
    case 'identity':
      publisherIdentity(Number(arg));
      break;
    case 'stations':
      stationManager();
      break;
    case 'remove':
      confirmRemoval(Number(arg));
      break;
    case 'forget': {
      const n = Number(arg);
      if (!stationSource(n)) return;
      try {
        ({ following, saved, history, readRevisions } = removeStation(n, {
          following,
          saved,
          history,
          readRevisions,
        }));
      } catch {
        toast('Could not remove this station. Check local storage.');
        return;
      }
      if (page === `station:${n}`) page = 'home';
      reading = '';
      track = -1;
      items = signals();
      remix();
      render();
      stationManager();
      toast('Station removed');
      break;
    }
    case 'follow': {
      const n = Number(arg);
      following = following.includes(n) ? following.filter((i) => i !== n) : [...following, n];
      write('following', following);
      remix();
      if (page === `station:${n}`) page = 'home';
      render();
      stationManager();
      break;
    }
    case 'remix':
      showMix();
      break;
    case 'shuffle':
      mood = selection('#mood');
      budget = parseInt(selection('#budget'));
      write('budget', budget);
      write('mood', mood);
      remix(true);
      dialog.close();
      render();
      toast('New mixtape ready');
      break;
    case 'open':
      article(find(arg));
      break;
    case 'resume':
      article(find(arg), reading === arg ? track : -1);
      break;
    case 'track':
      article(mix[Number(arg)]!, Number(arg));
      break;
    case 'finish':
      dialog.close();
      remix();
      render();
      toast('Mixtape complete!');
      break;
    case 'proof':
      proof(find(arg), previous ? Number(previous) : undefined);
      break;
    case 'secret':
      secret();
      break;
    case 'save': {
      const on = saved.includes(arg);
      saved = on ? saved.filter((s) => s !== arg) : [arg, ...saved];
      write('saved', saved);
      if (dialog.open) button.outerHTML = bookmark(find(arg));
      render();
      if (!dialog.open) toast(on ? 'Removed from saved' : 'Signal saved');
      break;
    }
    case 'bundles':
      pirate();
      break;
    case 'download': {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([bundle(exportable())], { type: 'application/json' }));
      link.download = 'sideband.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      break;
    }
    case 'sync':
      void update();
      break;
    case 'all':
    case 'unread':
      unread = cmd === 'unread';
      render();
      break;
    case 'filters':
      modal(
        'Filter signals',
        `${select('Topic', 'topic', topics, topic)}${select('Sort by', 'sort', ['Newest first', 'Oldest first'], oldest ? 'Oldest first' : 'Newest first')}${action('apply', 'Apply filters', 'primary wide')}`,
        'filter',
      );
      break;
    case 'apply':
      topic = selection('#topic');
      oldest = selection('#sort') === 'Oldest first';
      dialog.close();
      render();
      break;
    case 'clearfilters':
      topic = 'Any';
      oldest = false;
      render();
      break;
    case 'profile':
      modal(
        'Reader settings',
        `<p>Follows, saves and reading history stay ${transport.storage ? 'in the local SQLite database' : 'in this browser'}. Sideband keys are pinned on first use.</p>
      ${action('stations', icon('home') + 'Manage stations', 'secondary wide')}
      ${action('confirm', icon('reset') + 'Clear history', 'secondary wide')}`,
        'headphones',
      );
      break;
    case 'confirm':
      modal(
        'Clear reading history?',
        `<p>All signals will be marked unread and clue progress will reset. Saved signals won’t change.</p>${action('reset', 'Clear history', 'primary wide')}`,
        'history',
      );
      break;
    case 'reset':
      history = [];
      readRevisions = {};
      write('readRevisions', readRevisions);
      write('history', history);
      remix();
      navigate('home');
      break;
  }
});
dialog.addEventListener('close', () => document.body.append($('#toast')));
dialog.addEventListener('click', (e) => {
  const rect = dialog.getBoundingClientRect();
  if (
    e.target === dialog &&
    (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
  )
    dialog.close();
});
$('#search').insertAdjacentHTML('afterbegin', icon('search', 19));
$('#menu').innerHTML = icon('menu', 24);
input.oninput = () => {
  unread = false;
  topic = 'Any';
  oldest = false;
  render();
  window.scrollTo(0, 0);
};
window.addEventListener('keydown', (e) => {
  if (dialog.open || $('#welcome')) return;
  if (e.key === '/' && document.activeElement !== input) {
    e.preventDefault();
    input.focus();
  }
  if (e.key === 'Escape') {
    document.body.classList.remove('show');
    input.blur();
  }
});
void update(true);
