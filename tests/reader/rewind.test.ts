import { expect, test } from 'bun:test';
import { createIdentity, publish, type Story } from '../../src/core/protocol';
import { compare, coverFor, hasUpdate, lastReadIndex, textDiff } from '../../web/rewind';
import { integrityReason } from '../../src/reader/feed';

const story: Story = {
  title: 'The lake',
  summary: 'hi',
  body: 'hi',
  art: 0,
  clue: false,
  minutes: 1,
  topic: 'Nature',
};
const photo: Story = { ...story, image: { type: 'image/png', data: 'AAAA', alt: 'A sunset' } };

test('marks later revisions, not intervening events or unseen stories, as updated', () => {
  const key = createIdentity();
  const first = publish(key, undefined, { type: 'post', story });
  const other = publish(key, first, { type: 'post', story });
  const next = publish(key, other, { type: 'amend', target: 1, story: photo });
  const versions = [first, next];
  expect(hasUpdate(versions)).toBeFalse();
  expect(hasUpdate([first], first.seq)).toBeFalse();
  expect(hasUpdate(versions, first.seq)).toBeTrue();
  expect(hasUpdate(versions, next.seq)).toBeFalse();
  expect(lastReadIndex(versions, next.seq)).toBe(1);
  expect(lastReadIndex(versions, other.seq)).toBe(-1);
});

test('shows image additions, replacements, alt text and removals without demo art for blogs', () => {
  expect(coverFor(story, 7)).toBeUndefined();
  expect(coverFor(story, 0)).toBe('/art/0.webp');
  const added = compare(story, photo, 7, 1, 2);
  expect(added).toContain('Image added');
  expect(added).toContain('No image');
  expect(added).toContain('A sunset');
  expect(added).not.toContain('<h3>Text</h3>');
  expect(compare(photo, story, 7, 2, 3)).toContain('Image removed');
  expect(compare(photo, { ...photo, image: { ...photo.image!, data: 'AAAB' } }, 7, 2, 3)).toContain(
    'Image replaced',
  );
  const alt = compare(photo, { ...photo, image: { ...photo.image!, alt: '<unsafe>' } }, 7, 2, 3);
  expect(alt).toContain('Image description');
  expect(alt).not.toContain('<unsafe>');
  expect(alt).not.toContain('Image replaced');
});

test('highlights only changed words, escapes untrusted text, and bounds large comparisons', () => {
  const output = compare(
    story,
    { ...story, title: 'The sea', body: 'hi <script>alert(1)</script>' },
    7,
    1,
    3,
  );
  expect(output).toContain('The <del>lake</del><ins>sea</ins>');
  expect(output).toContain('&lt;script&gt;');
  expect(output).not.toContain('<script>');
  expect(textDiff('word '.repeat(2000), 'other '.repeat(2000))).toContain('</del>\n<ins>');
});

test('distinguishes integrity alerts from a network failure', () => {
  expect(integrityReason(new Error('Conflicting head'))).toContain('conflicting');
  expect(integrityReason(new Error('Rollback'))).toContain('older');
  expect(integrityReason(new Error('Station key changed. Kept the pinned key.'))).toContain('key changed');
  expect(integrityReason(new TypeError('Failed to fetch'))).toBeUndefined();
});
