import { expect, test } from 'bun:test';
import { feedUrl } from '../../src/reader/feed';

test('pasted station URLs use the plain feed.json filename', () => {
  const base = 'http://127.0.0.1:3001/public/sideband/';
  for (const filename of ['feed.json', 'feed%2Ejson', 'feed%2ejson']) {
    expect(feedUrl(base + filename)).toBe(base + 'feed.json');
  }
  expect(feedUrl('https://example.com/feed%2Ejson#test')).toBe('https://example.com/feed.json');
});

test('requires a feed manifest and rejects credentials or remote plain HTTP', () => {
  expect(() => feedUrl('http://example.com/feed.json')).toThrow();
  expect(() => feedUrl('https://example.com/head.json')).toThrow();
  expect(() => feedUrl('https://user:pass@example.com/feed.json')).toThrow();
});
