export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError('isqrt of a negative number');
  if (n < 2n) return n;
  let root = n;
  let next = (root + 1n) / 2n;
  while (next < root) {
    root = next;
    next = (root + n / root) / 2n;
  }
  return root;
}

/** Half the likely range `daysAhead` days out, from the spread of the monthly net flows (B11). */
export function rangeHalfWidth(netFlows: readonly bigint[], daysAhead: number): bigint {
  const count = BigInt(netFlows.length);
  if (count < 2n || daysAhead <= 0) return 0n;
  const sum = netFlows.reduce((total, flow) => total + flow, 0n);
  const squares = netFlows.reduce((total, flow) => total + flow * flow, 0n);
  return isqrt(((count * squares - sum * sum) * BigInt(daysAhead)) / (30n * count * (count - 1n)));
}
