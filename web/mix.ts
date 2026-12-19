type Track = { id: string; station: number; minutes: number; topic: string };

// Keep one wildcard from the least recently visited station, then favor the
// chosen topic. Replay read stories only once the inbox is empty.
export function mixtape<T extends Track>(
  items: T[],
  recent: string[],
  budget: number,
  topic: string,
  shuffle: boolean,
) {
  const unread = items.filter((s) => !recent.includes(s.id));
  const pool = (unread.length ? unread : items).filter((s) => s.minutes <= budget);
  const mix: T[] = [];
  if (!pool.length) return mix;
  const order = new Map(pool.map((s, i) => [s.id, shuffle ? Math.random() : i]));
  const rank = (s: T) => {
    const pos = recent.findIndex((id) => id.startsWith(`${s.station}-`));
    return pos === -1 ? Infinity : pos;
  };
  const wildcard = pool.reduce((a, b) => (rank(a) >= rank(b) ? a : b));
  pool.sort(
    (a, b) => Number(b.topic === topic) - Number(a.topic === topic) || order.get(a.id)! - order.get(b.id)!,
  );
  let remaining = budget - wildcard.minutes;
  for (const signal of pool) {
    if (signal === wildcard || signal.minutes > remaining) continue;
    mix.push(signal);
    remaining -= signal.minutes;
  }
  mix.splice(Math.min(pool.indexOf(wildcard), mix.length), 0, wildcard);
  return mix;
}
