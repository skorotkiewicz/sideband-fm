import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { readText } from './read-text';

const publicFile =
  /^\/(?:\.well-known\/(?:sideband|head|events)\.json|(?:public\/)?(?:sideband\/(?:feed|head|events)\.json|(?:rss|atom|feed)\.xml))$/;

export function previewPorts(value = '3001,3002') {
  const ports = new Set<number>();
  for (const port of value
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
      throw new Error('SIDEBAND_PREVIEW_PORTS must list ports between 1024 and 65535.');
    ports.add(Number(port));
  }
  return ports;
}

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

export async function fetchFeed(req: Request, readerPort: number, ports: ReadonlySet<number>) {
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
  const url = typeof input?.url === 'string' ? URL.parse(input.url) : null;
  if (!url || url.username || url.password || url.hash) return reply(400, 'Invalid feed URL.');

  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(9000)]);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const local = hostname === 'localhost' || hostname === '127.0.0.1';
  try {
    const target = new URL(url);
    if (local) {
      if (url.protocol !== 'http:' || !ports.has(Number(url.port)) || Number(url.port) === readerPort)
        return reply(403, 'Use HTTP on a port allowed by SIDEBAND_PREVIEW_PORTS.');
      if (url.search || !publicFile.test(url.pathname))
        return reply(
          404,
          'Local preview only serves public Sideband files and rss.xml, atom.xml or feed.xml.',
        );
      target.hostname = '127.0.0.1';
    } else {
      if (url.protocol !== 'https:' || url.port || (!isIP(hostname) && !hostname.includes('.')))
        return reply(403, 'Use a public HTTPS feed on port 443.');
      // Resolve once, reject mixed public/private answers, then connect to the
      // checked IP. A second lookup at connect time would allow DNS rebinding.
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
    }

    const result = await fetch(target, {
      headers: { Host: url.host },
      tls: local
        ? undefined
        : {
            serverName: hostname,
            rejectUnauthorized: true,
            checkServerIdentity: (_: string, cert: PeerCertificate) => checkServerIdentity(hostname, cert),
          },
      credentials: 'omit',
      proxy: false,
      redirect: 'manual',
      signal,
    });
    if (!result.ok || !result.body) {
      await result.body?.cancel();
      if (result.status >= 300 && result.status < 400)
        return reply(422, 'Feed redirected. Enter its final URL instead.');
      return reply(404, `Station unavailable (HTTP ${result.status}).`);
    }
    // Bound the decoded body and never serve upstream HTML or upstream headers.
    return reply(200, await readText(result, 2_000_000));
  } catch (error) {
    if (signal.aborted) return reply(504, 'Feed request timed out.');
    if (error instanceof Error && error.message === 'Response too large')
      return reply(413, 'Feed response exceeds 2 MB.');
    return reply(502, 'Cannot reach the feed. Check the URL and the feed server.');
  }
}
