import { Parser } from 'htmlparser2';
import { readText } from '../network/read-text.js';
import { MAX_XML, parseSyndication, type Syndication } from '../core/syndication.js';
import { FeedAccessError, isManifest, readManifest, request, stationUrl, type Source } from './feed.js';

export type XmlSource = Omit<Syndication, 'entries'> & { url: string };
export type XmlFeed = Syndication & { url: string };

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

export function alternateUrl(page: URL, base: URL, href: string, xml = false) {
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
  if (xml ? !isManifest(url) : isManifest(url)) return url.href;
}

// Inspect links without executing markup or fetching subresources. Limit discovery
// to the first advertised URL per format, and prefer Sideband regardless of order.
function advertisedFeeds(page: URL, html: string) {
  let base = page;
  const links = new Map<string, string>();
  const parser = new Parser({
    onopentag(name, attrs) {
      if (!attrs.href) return;
      if (name === 'base') base = URL.parse(attrs.href, page) ?? page;
      if (name !== 'link' || !attrs.rel?.toLowerCase().split(/\s+/).includes('alternate')) return;
      const type = attrs.type?.split(';')[0]?.trim().toLowerCase();
      if (
        type !== 'application/vnd.sideband+json' &&
        type !== 'application/rss+xml' &&
        type !== 'application/atom+xml'
      )
        return;
      const xml = type !== 'application/vnd.sideband+json';
      const url = alternateUrl(page, base, attrs.href, xml);
      if (url && !links.has(type)) links.set(type, url);
    },
  });
  parser.end(html);
  const signed = links.get('application/vnd.sideband+json');
  links.delete('application/vnd.sideband+json');
  return { signed, xml: [...links.values()] };
}

export async function readXml(raw: string, get = request): Promise<XmlFeed> {
  const page = stationUrl(raw);
  const response = await get(page);
  const xml = await readText(response, MAX_XML);
  return { ...parseSyndication(xml, response.finalUrl ?? page.href), url: page.href };
}

export async function discoverFeed(raw: string, get = request): Promise<Source | XmlFeed> {
  let page = blogUrl(raw);
  if (isManifest(page)) return readManifest(page.href, get);
  if (/\.(xml|rss|atom)$/i.test(page.pathname)) return readXml(page.href, get);

  // Some feeds have no extension. Local previews expose feed files, not a homepage.
  const requested = page.href;
  const text = await get(page)
    .then((r) => {
      if (r.finalUrl) page = stationUrl(r.finalUrl);
      return readText(r, MAX_XML);
    })
    .catch((error) => {
      if (error instanceof FeedAccessError) throw error;
      return '';
    });
  if (/<(?:rss|(?:atom:)?feed)(?:\s|>)/i.test(text.slice(0, 2048)) && !/<html\b/i.test(text.slice(0, 2048)))
    return { ...parseSyndication(text, page.href), url: requested };
  if (isManifest(page)) return readManifest(page.href, get);
  const links = advertisedFeeds(page, text.slice(0, 512_000));
  const local = ['localhost', '127.0.0.1'].includes(page.hostname);
  const paths = ['/sideband/feed.json', '/.well-known/sideband.json'];
  if (local) paths.push('/public/sideband/feed.json');
  const candidates = new Set<string>();
  if (links.signed) candidates.add(links.signed);
  for (const path of paths) candidates.add(new URL(path, page).href);
  for (const url of candidates) {
    try {
      return await readManifest(url, get);
    } catch (error) {
      if (error instanceof FeedAccessError) throw error;
      // Missing path, inaccessible response, or not a Sideband manifest.
    }
  }
  if (links.signed) throw new Error('The advertised Sideband feed could not be loaded.');
  const xml = new Set(links.xml);
  for (const file of ['rss.xml', 'atom.xml', 'feed.xml']) {
    xml.add(new URL('/' + file, page).href);
    if (local) xml.add(new URL('/public/' + file, page).href);
  }
  for (const url of xml) {
    try {
      return await readXml(url, get);
    } catch (error) {
      if (error instanceof FeedAccessError) throw error;
      // A feed is optional at each conventional path.
    }
  }
  throw new Error('No Sideband feed found and no readable RSS or Atom feed. Check the URL.');
}
