import { isManifest, readManifest, readText, request, stationUrl, type Source } from './feed';

export function blogUrl(raw: string) {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value)) return stationUrl(value);
  // Accept a bare domain (and port), but not a relative path or a different scheme.
  const local = /^(localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.test(value);
  const url = stationUrl(`${local ? 'http' : 'https'}://${value}`);
  if (!local && (!url.hostname.includes('.') || /^[/?#\\]/.test(value)))
    throw new Error('Enter a blog domain or a full URL.');
  return url;
}

export function alternateUrl(page: URL, base: URL, href: string) {
  const target = URL.parse(href, base);
  if (
    !target ||
    target.origin !== page.origin ||
    target.username ||
    target.password ||
    target.protocol !== page.protocol
  )
    return;
  const url = stationUrl(target.href);
  if (isManifest(url)) return url.href;
}

async function advertisedFeed(page: URL) {
  const html = await readText(await request(page), 512_000);
  // Detached template contents are inert: no scripts, image loads or navigation.
  const template = document.createElement('template');
  template.innerHTML = html;
  const baseHref = template.content.querySelector('base[href]')?.getAttribute('href');
  const base = URL.parse(baseHref ?? '', page) ?? page;
  for (const link of template.content.querySelectorAll('link[rel~="alternate" i][type][href]')) {
    const type = link.getAttribute('type')!.split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/vnd.sideband+json') continue;
    const url = alternateUrl(page, base, link.getAttribute('href')!);
    if (url) return url;
  }
}

export async function discoverFeed(raw: string): Promise<Source> {
  const page = blogUrl(raw);
  if (isManifest(page)) return readManifest(page.href);

  // A blog may only enable CORS on its feed. Try the fixed paths even if the
  // browser cannot read the HTML. Never follow a link to another origin.
  const advertised = await advertisedFeed(page).catch(() => undefined);
  const candidates = new Set<string>();
  if (advertised) candidates.add(advertised);
  candidates.add(new URL('/sideband/feed.json', page).href);
  candidates.add(new URL('/.well-known/sideband.json', page).href);
  if (['localhost', '127.0.0.1'].includes(page.hostname))
    candidates.add(new URL('/public/sideband/feed.json', page).href);

  // Stop at the first valid manifest. A key, signature or history failure in
  // loadFeed must surface to the reader, never trigger another candidate.
  for (const url of candidates) {
    try {
      return await readManifest(url);
    } catch {
      // Missing path, inaccessible response, or not a Sideband manifest.
    }
  }
  throw new Error('No Sideband feed found. Paste a direct feed.json URL or check the site’s CORS settings.');
}
