import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { readText } from './read-text';

const publicFile =
  /^\/(?:\.well-known\/(?:sideband|head|events)\.json|(?:public\/)?(?:sideband\/(?:feed|head|events)\.json|(?:rss|atom|feed)\.xml))$/;

const maxRedirects = 5;
const redirects = new Set([301, 302, 303, 307, 308]);
const localHost = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

// Only globally routable unicast destinations. Exclude special-use, private,
// documentation, translation and transition ranges as well as local metadata.
const reserved = new BlockList();
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '168.63.129.16/32',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]) {
  const [address, bits] = range.split('/');
  reserved.addSubnet(address!, Number(bits), address!.includes(':') ? 'ipv6' : 'ipv4');
}
const unicast = new BlockList();
unicast.addSubnet('2000::', 3, 'ipv6');

export function publicAddress(ip: string) {
  if (isIP(ip) === 4) return !reserved.check(ip);
  return isIP(ip) === 6 && !ip.includes('%') && unicast.check(ip, 'ipv6') && !reserved.check(ip, 'ipv6');
}

const headers = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
function reply(status: number, message: string) {
  return new Response(message, { status, headers });
}

// Only the user's starting origin or a saved subscription can select local access.
// A redirect must never switch a public request into the local branch.
async function destination(start: URL, url: URL, readerPort: number, signal: AbortSignal) {
  if (url.href.length > 8192 || url.username || url.password || url.hash)
    return reply(400, 'Invalid feed URL.');
  const target = new URL(url);
  if (localHost(start)) {
    const port = Number(url.port || 80);
    if (url.protocol !== 'http:' || url.origin !== start.origin || port === 0 || port === readerPort)
      return reply(403, 'Use the original local HTTP host and port, not the reader’s own port.');
    // Missing homepages are not fatal: discovery can still try known feed paths.
    if (url.href.includes('?') || !publicFile.test(url.pathname))
      return reply(404, 'Local access only serves public Sideband files and rss.xml, atom.xml or feed.xml.');
    target.hostname = '127.0.0.1';
    return target;
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (localHost(url) || url.protocol !== 'https:' || url.port || (!isIP(hostname) && !hostname.includes('.')))
    return reply(403, 'Use a public HTTPS feed on port 443.');
  // Connect to a checked address, not the DNS name. Reject mixed DNS answers.
  const addresses = await Promise.race([
    lookup(hostname, { all: true }),
    once(signal, 'abort').then(() => {
      throw signal.reason;
    }),
  ]);
  if (!addresses.length || !addresses.every(({ address }) => publicAddress(address)))
    return reply(403, 'Feed must resolve to a public address.');
  const { address, family } = addresses.find((a) => a.family === 4) ?? addresses[0]!;
  target.hostname = family === 6 ? `[${address}]` : address;
  return target;
}

export async function fetchFeed(req: Request, readerPort: number) {
  const host = req.headers.get('host');
  if (
    ![`localhost:${readerPort}`, `127.0.0.1:${readerPort}`].includes(host ?? '') ||
    req.headers.get('origin') !== `http://${host}` ||
    (req.headers.has('sec-fetch-site') && req.headers.get('sec-fetch-site') !== 'same-origin')
  )
    return reply(403, 'Only the local Sideband reader can request feeds.');
  if (req.method !== 'POST') return reply(405, 'Use POST.');
  if (req.headers.get('content-type') !== 'application/json') return reply(415, 'Use JSON.');
  const input = await req.json().catch(() => null);
  const start = typeof input?.url === 'string' ? URL.parse(input.url) : null;
  if (!start) return reply(400, 'Invalid feed URL.');

  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(9000)]);
  let url = start;
  try {
    for (let hop = 0; ; hop++) {
      signal.throwIfAborted();
      const target = await destination(start, url, readerPort, signal);
      if (target instanceof Response) return target;
      const hostname = url.hostname.replace(/^\[|\]$/g, '');
      const result = await fetch(target, {
        headers: { Host: url.host },
        tls: localHost(start)
          ? undefined
          : {
              serverName: hostname,
              rejectUnauthorized: true,
              checkServerIdentity: (_: string, cert: PeerCertificate) => checkServerIdentity(hostname, cert),
            },
        credentials: 'omit',
        keepalive: false,
        proxy: false,
        redirect: 'manual',
        signal,
      });
      if (!result.ok || !result.body) {
        await result.body?.cancel();
        if (!redirects.has(result.status)) return reply(404, `Station unavailable (HTTP ${result.status}).`);
        if (hop === maxRedirects) return reply(422, 'Too many feed redirects.');
        const location = result.headers.get('location');
        const next = location && URL.parse(location, url);
        if (!next) return reply(422, 'Invalid feed redirect.');
        next.hash = '';
        url = next;
        continue;
      }
      // Do not forward upstream headers. Only report our validated final URL.
      const response = reply(200, await readText(result, 2_000_000));
      if (hop) response.headers.set('X-Sideband-Final-URL', url.href);
      return response;
    }
  } catch (error) {
    if (signal.aborted) return reply(504, 'Feed request timed out.');
    if (error instanceof Error && error.message === 'Response too large')
      return reply(413, 'Feed response exceeds 2 MB.');
    return reply(502, 'Cannot reach the feed. Check the URL and the feed server.');
  }
}
