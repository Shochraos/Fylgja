// Values PostgreSQL can store for an imported booking: days from 1900 on (it has no year 0) and 64-bit integer amounts.
const earliestImportDay = '1900-01-01';
const largestMinor = 2n ** 63n - 1n;
const smallestMinor = -(2n ** 63n);

export function isImportDay(day: string): boolean {
  return day >= earliestImportDay;
}

export function isStorableMinor(minor: bigint): boolean {
  return minor >= smallestMinor && minor <= largestMinor;
}
