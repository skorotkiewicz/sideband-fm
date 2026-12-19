import { hash, replay, verifySignature, type FeedEvent, type Story } from './protocol';

// Share a selected post's signed revisions, not unrelated history. This verifies
// authorship, not freshness: there might be later amendments or a retraction.
export function bundle(selected: { versions: FeedEvent[] }[]) {
  return JSON.stringify({ format: 'sideband-1', signals: selected.map((item) => item.versions) });
}

export function openBundle(raw: string, knownLog?: (pin: string) => readonly FeedEvent[] | undefined) {
  if (new TextEncoder().encode(raw).length > 2_000_000) throw new Error('Bundle too large');
  const data = JSON.parse(raw);
  if (
    data?.format !== 'sideband-1' ||
    !Array.isArray(data.signals) ||
    !data.signals.length ||
    data.signals.length > 100
  )
    throw new Error('Invalid bundle');
  return data.signals.map((versions: unknown[]) => {
    if (!Array.isArray(versions) || !versions.length || versions.length > 50)
      throw new Error('Invalid revisions');
    const signed = versions.map((v) => verifySignature(v));
    const first = signed[0]!;
    if (
      first.payload.type !== 'post' ||
      signed
        .slice(1)
        .some(
          (v, i) =>
            v.feed !== first.feed ||
            v.seq <= signed[i]!.seq ||
            v.payload.type !== 'amend' ||
            v.payload.target !== first.seq,
        )
    )
      throw new Error('Invalid revision');
    const known = knownLog?.(first.feed);
    if (known?.length) {
      for (const event of signed) {
        const local = known[event.seq - 1];
        if (local && hash(local) !== hash(event)) throw new Error('Conflicting history');
        if (
          !local &&
          event.grant?.signature !== known.at(-1)!.grant?.signature &&
          (!event.grant || event.grant.start <= known.length)
        )
          throw new Error('Unauthorized signing key change');
      }
    }
    return { ...replay(signed).posts.get(first.seq)!.story, pin: first.feed };
  }) as (Story & { pin: string })[];
}
