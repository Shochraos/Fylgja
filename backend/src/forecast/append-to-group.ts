/** Adds the item to its group in place, because copying the group for every item takes time quadratic in its size. */
export function appendToGroup<K, T>(groups: Map<K, T[]>, key: K, item: T): void {
  const group = groups.get(key);
  if (group === undefined) groups.set(key, [item]);
  else group.push(item);
}
