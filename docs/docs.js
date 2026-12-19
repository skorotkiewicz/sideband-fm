(() => {
  'use strict';
  const $ = (selector) => document.querySelector(selector);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const chapters = all('main section');
  const nav = $('#chapters');
  const menu = $('#menu');
  const search = $('#search');
  const input = $('#search input');
  const results = $('#results');

  function setMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  }
  menu.onclick = () => setMenu(!nav.classList.contains('open'));
  document.addEventListener('click', (event) => {
    if (!menu.contains(event.target) && (!nav.contains(event.target) || event.target.closest('a')))
      setMenu(false);
  });
  function highlight() {
    const top = $('header').offsetHeight + 45;
    const last = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
    const section = last
      ? chapters.at(-1)
      : (chapters.findLast((s) => s.getBoundingClientRect().top <= top) ?? chapters[0]);
    const active = $(`nav a[href="#${section.id}"]`);
    if (active.hasAttribute('aria-current')) return;
    $('nav a[aria-current]')?.removeAttribute('aria-current');
    active.setAttribute('aria-current', 'location');
    if (
      active.offsetTop < nav.scrollTop ||
      active.offsetTop + active.offsetHeight > nav.scrollTop + nav.clientHeight
    )
      nav.scrollTop = active.offsetTop - nav.clientHeight / 2;
  }
  window.addEventListener('scroll', highlight, { passive: true });
  window.addEventListener('resize', highlight);
  highlight();
  function theme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    $('#theme').setAttribute('aria-pressed', String(dark));
  }
  try {
    theme(localStorage.getItem('sideband-docs-theme') === 'dark');
  } catch {
    /* Storage is optional. */
  }
  $('#theme').onclick = () => {
    theme(!document.documentElement.classList.contains('dark'));
    try {
      localStorage.setItem(
        'sideband-docs-theme',
        document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      );
    } catch {
      /* No persistence. */
    }
  };

  const index = chapters.map((section) => ({
    id: section.id,
    title: section.querySelector('h1,h2').textContent,
    text: [...section.querySelectorAll('h3,p,li,tr,pre')]
      .map((e) => e.textContent)
      .join(' ')
      .replace(/\s+/g, ' '),
  }));
  function showResults() {
    const term = input.value.toLowerCase().trim();
    results.replaceChildren();
    for (const { id, title, text } of index) {
      const at = text.toLowerCase().indexOf(term);
      if (at < 0 && !title.toLowerCase().includes(term)) continue;
      const a = document.createElement('a');
      a.href = '#' + id;
      a.textContent = title;
      const snippet = document.createElement('small');
      snippet.textContent = (at > 30 ? '…' : '') + text.slice(Math.max(0, at - 30), at + 100);
      a.append(snippet);
      a.onclick = () => search.close();
      if (term && title.toLowerCase().includes(term)) results.prepend(a);
      else results.append(a);
    }
    if (!results.childElementCount) results.innerHTML = '<p>No matching section. Try “grant” or “head”.</p>';
    results.scrollTop = 0;
  }
  $('#find').onclick = () => {
    setMenu(false);
    input.value = '';
    showResults();
    search.showModal();
    input.focus();
  };
  input.oninput = showResults;
  search.addEventListener('click', (e) => {
    if (e.target === search) search.close();
  });
  document.addEventListener('keydown', (e) => {
    if (search.open) {
      if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        results.firstElementChild?.click();
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling;
        if (e.target === input) results.querySelector('a')?.focus();
        else if (next?.tagName === 'A') next.focus();
        else input.focus();
      }
      return;
    }
    if (e.key === 'Escape') setMenu(false);
    if ((e.key === '/' && !e.ctrlKey && !e.metaKey) || ((e.metaKey || e.ctrlKey) && e.key === 'k')) {
      e.preventDefault();
      $('#find').click();
    }
  });

  const copy = $('.copy');
  const example = $('#example');
  const files = all('[data-file]');
  const notes = {
    'feed.json': ['manifest', 'Manifest', 'Find the publisher’s root key and the two sibling files.'],
    'head.json': ['head', 'Checkpoint', 'Verify the signer, expiry and expected hash of event 3.'],
    'events.json': ['events', 'History', 'Follow a post, a key rotation and an edit to the original post.'],
  };
  const expectedPin = JSON.parse(example.textContent).pin;
  let raw = example.textContent;
  let timer;
  function showFile(file, value) {
    raw = JSON.stringify(value, null, 2);
    example.replaceChildren();
    for (const text of raw.split('\n')) {
      const line = document.createElement('span');
      line.className = 'line';
      let offset = 0;
      for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|\b(?:true|false|null|\d+)\b/g)) {
        const part = document.createElement('span');
        part.textContent = token[0];
        line.append(text.slice(offset, token.index));
        offset = token.index + token[0].length;
        part.className = text[offset] === ':' ? 'key' : token[0][0] === '"' ? 'string' : 'num';
        line.append(part);
      }
      line.append(text.slice(offset));
      example.append(line);
    }
    example.parentElement.scrollTo(0, 0);
    const [target, title, description] = notes[file];
    $('.caption span').innerHTML = `<b>${title}.</b> ${description}`;
    $('.caption a').href = '#' + target;
    files.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.file === file)));
  }
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(raw);
    } catch {
      const selection = getSelection();
      selection.selectAllChildren(example);
      if (!document.execCommand('copy')) {
        copy.querySelector('span').textContent = 'Select & copy';
        return;
      }
      selection.removeAllRanges();
    }
    clearTimeout(timer);
    copy.querySelector('span').textContent = 'Copied';
    copy.querySelector('use').setAttribute('href', '#check');
    timer = setTimeout(() => {
      copy.querySelector('span').textContent = 'Copy';
      copy.querySelector('use').setAttribute('href', '#copy-icon');
    }, 1500);
  };

  // Independent byte-level interoperability check for this fixed public example only.
  // Use the library's sync() for real feeds: this is not a general schema validator.
  const canonical = (x) =>
    x === null || typeof x !== 'object'
      ? JSON.stringify(x)
      : '{' +
        Object.keys(x)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canonical(x[k]))
          .join(',') +
        '}';
  const bytes = (domain, value) => new TextEncoder().encode(`sideband:v1:${domain}\0${canonical(value)}`);
  const unhex = (value) => Uint8Array.from(value.match(/../g), (v) => parseInt(v, 16));
  async function checkSample(vector) {
    const require = (ok) => {
      if (!ok) throw Error('Fixture mismatch');
    };
    async function verify(domain, key, { signature, ...data }) {
      const publicKey = await crypto.subtle.importKey('raw', unhex(key), 'Ed25519', false, ['verify']);
      require(await crypto.subtle.verify('Ed25519', publicKey, unhex(signature), bytes(domain, data)));
    }
    const head = vector['head.json'],
      events = vector['events.json'],
      pin = vector['feed.json'].pin,
      grant = head.grant;
    require(
      pin === expectedPin &&
        head.feed === pin &&
        grant.feed === pin &&
        grant.start === 2 &&
        head.seq === 3 &&
        events.length === 3,
    );
    require(
      grant.issued <= vector.verifyAt && vector.verifyAt < head.expires && head.expires <= grant.expires,
    );
    await verify('grant', pin, grant);
    await verify('head', grant.key, head);
    let previous = null;
    for (const [i, event] of events.entries()) {
      require(event.feed === pin && event.seq === i + 1 && event.prev === previous);
      require(event.payload.type === ['post', 'rotate', 'amend'][i]);
      if (i === 0) require(!event.grant);
      else
        require(
          canonical(event.grant) === canonical(grant) &&
            event.time >= grant.issued &&
            event.time < grant.expires,
        );
      await verify('event', i ? grant.key : pin, event);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes('link', event)));
      previous = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
      require(previous === vector.hashes[i]);
    }
    require(
      grant.prev === vector.hashes[0] &&
        events[2].payload.target === 1 &&
        previous === head.hash &&
        head.hash === $('#expected-hash').textContent,
    );
  }
  const run = $('#run'),
    status = $('#status');
  showFile('feed.json', JSON.parse(raw));
  fetch('./vectors.json')
    .then((response) => response.json())
    .then((vector) => {
      showFile('feed.json', vector['feed.json']);
      for (const button of files)
        button.onclick = () => showFile(button.dataset.file, vector[button.dataset.file]);
      run.disabled = false;
      run.onclick = async () => {
        run.disabled = true;
        status.textContent = 'Checking signatures and event links…';
        try {
          if (!window.crypto?.subtle) throw new DOMException('Web Crypto unavailable', 'NotSupportedError');
          await checkSample(vector);
          status.textContent =
            'Passed · 5 Ed25519 signatures and 3 SHA-256 links match at the fixture clock.';
        } catch (error) {
          status.textContent =
            error.name === 'NotSupportedError'
              ? 'Use a browser with Ed25519 Web Crypto on HTTPS or localhost.'
              : 'Check failed. The reference signatures or hashes did not match.';
        } finally {
          run.disabled = false;
        }
      };
    })
    .catch(() => {
      files.slice(1).forEach((b) => (b.disabled = true));
      status.textContent = 'Serve docs/ on localhost or HTTPS to load vectors.json and run checks.';
      $('.caption span').textContent = 'Serve docs/ over HTTP to browse all three files.';
    });
})();
