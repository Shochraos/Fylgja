// Stable React keys for a day's forecast entries: one source can appear twice
// on a day, so the key counts the earlier entries with the same source.

interface KeyedSource {
  readonly day: string;
  readonly sourceId: string;
}

/** Each entry with a key unique among `entries`. */
export function keyedEntries<T extends KeyedSource>(entries: readonly T[]): { readonly key: string; readonly entry: T }[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = `${entry.day}-${entry.sourceId}`;
    const repeat = seen.get(base) ?? 0;
    seen.set(base, repeat + 1);
    return { key: `${base}-${repeat}`, entry };
  });
}
