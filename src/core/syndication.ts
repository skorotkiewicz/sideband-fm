import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Parser } from 'htmlparser2';
import { SaxesParser } from 'saxes';
import type { Story } from './protocol.js';

export const MAX_XML = 2_000_000;
export type Entry = {
  id: string;
  title: string;
  summary: string;
  body: string;
  author: string;
  time: number;
  link?: string;
};
export type Syndication = { format: 'RSS' | 'Atom'; name: string; entries: Entry[] };
export const fingerprint = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));
export const clip = (s: string, n: number) => s.slice(0, n).toWellFormed();
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

// Only collect text. No DOM, external entities, styles, embedded media or network access.
function htmlText(input: string) {
  let text = '',
    hidden = 0,
    tags = 0;
  const skip = /^(script|style|template|iframe|noscript)$/;
  const parser = new Parser({
    onopentag(name) {
      if (++tags > 30_000) throw new Error('Article markup limit exceeded');
      if (skip.test(name)) hidden++;
      if (name === 'br') text += '\n';
    },
    ontext(value) {
      if (!hidden) text += value;
    },
    onclosetag(name) {
      if (skip.test(name)) hidden--;
      if (/^(p|div|li|h[1-6]|blockquote|tr)$/.test(name)) text += '\n';
    },
  });
  parser.end(input);
  return text.split('\n').map(clean).filter(Boolean).join('\n\n');
}

type Element = {
  name: string;
  attrs: Record<string, string>;
  base?: string;
  text: string;
  children: Element[];
};

function xmlTree(xml: string, base?: string) {
  if (new TextEncoder().encode(xml).length > MAX_XML) throw new Error('Feed exceeds 2 MB');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    throw new Error('XML declarations for entities or DTDs are not allowed');
  const root: Element = { name: '', attrs: {}, text: '', base, children: [] };
  const stack = [root];
  const parser = new SaxesParser();
  let nodes = 0;
  parser.on('opentag', ({ name, attributes }) => {
    if (++nodes > 30_000 || stack.length > 48) throw new Error('XML structure limit exceeded');
    const parent = stack.at(-1)!;
    const relative = attributes['xml:base'];
    const element: Element = {
      name: name.toLowerCase().replace(/^atom:/, ''),
      attrs: attributes,
      children: [],
      text: '',
      base: relative ? URL.parse(relative, parent.base)?.href : parent.base,
    };
    if (element.base && element.base.length > 4096) throw new Error('XML base URL is too long');
    parent.children.push(element);
    stack.push(element);
  });
  const append = (value: string) => {
    stack.at(-1)!.text += value;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const el = stack.pop()!;
    if (!/^(script|style|iframe)$/.test(el.name)) append(el.text + ' ');
  });
  parser.on('error', () => {
    throw new Error('Malformed feed XML');
  });
  parser.write(xml).close();
  return root.children[0]!;
}

export function articleLink(raw?: string, base?: string) {
  const link = raw && URL.parse(raw, base);
  if (link && /^https?:$/.test(link.protocol) && !link.username && !link.password && link.href.length <= 2048)
    return link.href;
}

const child = (el: Element, name: string) => el.children.find((c) => c.name === name);
const field = (el: Element, name: string) => child(el, name)?.text.trim() ?? '';
function content(el: Element, name: string, html = false) {
  const node = child(el, name);
  if (!node) return '';
  return html || node.attrs.type === 'html' ? htmlText(node.text) : clean(node.text);
}

export function parseSyndication(xml: string, base?: string): Syndication {
  const root = xmlTree(xml, base);
  const atom = root.name === 'feed';
  const channel = atom ? root : root.name === 'rss' ? child(root, 'channel') : undefined;
  if (!channel) throw new Error('Expected an RSS 2.0 or Atom feed');
  const name = clip(clean(content(channel, 'title')), 80) || 'Untitled feed';
  const feedAuthor = child(channel, 'author');
  const entries = new Map<string, Entry>();
  for (const item of channel.children) {
    if (item.name !== (atom ? 'entry' : 'item')) continue;
    const anchor = item.children.find(
      (c) =>
        c.name === 'link' &&
        (atom ? (!c.attrs.rel || c.attrs.rel === 'alternate') && c.attrs.href : c.text.trim()),
    );
    const guid = child(item, 'guid');
    const permalink = guid?.attrs.isPermaLink !== 'false' ? articleLink(guid?.text.trim()) : undefined;
    const link =
      articleLink(atom ? anchor?.attrs.href : anchor?.text.trim(), anchor?.base) ??
      (atom ? undefined : permalink);
    const title = clean(content(item, 'title'));
    const summary = atom ? content(item, 'summary') : content(item, 'description', true);
    const body =
      (atom ? content(item, 'content') : content(item, 'content:encoded', true)) || summary || title;
    if (!body && !link) continue;
    const identity = field(item, atom ? 'id' : 'guid') || link || title || body;
    const id = fingerprint(identity);
    if (entries.has(id)) continue;
    if (entries.size >= 500) throw new Error('Feed exceeds 500 entries');
    const authorNode = child(item, 'author') ?? feedAuthor;
    const author = atom
      ? authorNode
        ? field(authorNode, 'name')
        : ''
      : field(item, 'dc:creator') || field(item, 'author');
    const date = atom
      ? field(item, 'published') || field(item, 'updated')
      : field(item, 'pubdate') || field(item, 'dc:date');
    entries.set(id, {
      id,
      title: clip(title || clean(body) || link!, 200),
      summary: clip(clean(summary || body || link!), 400),
      body: clip(body || link!, 12000),
      author: clip(clean(author), 160),
      link,
      time: Date.parse(date) || 0,
    });
  }
  return { name, format: atom ? 'Atom' : 'RSS', entries: [...entries.values()] };
}

export function entryStory(entry: Entry, body = entry.body): Story {
  return {
    title: entry.title,
    summary: entry.summary,
    body,
    minutes: Math.min(60, Math.ceil(body.split(/\s+/).length / 220)),
    topic: 'Culture',
    art: 0,
    clue: false,
  };
}
