import { expect, test } from 'bun:test';
import type { ManualEntryFigures } from '../../src/net-worth/figures';
import { entryAt, newestEntry } from '../../src/net-worth/manual-balance';

const entry = (day: string, amountMinor: bigint): ManualEntryFigures => ({ day, amountMinor, paidInMinor: null });

const entries = [entry('2026-03-01', 3n), entry('2026-01-15', 1n), entry('2026-02-10', 2n)];

test('the entry at a day is the newest entry on or before that day', () => {
  expect(entryAt(entries, '2026-02-28')?.amountMinor).toBe(2n);
  expect(entryAt(entries, '2026-01-15')?.amountMinor).toBe(1n);
  expect(entryAt(entries, '2026-12-31')?.amountMinor).toBe(3n);
});

test('a day before every entry has no entry', () => {
  expect(entryAt(entries, '2026-01-14')).toBeNull();
});

test('the newest entry has the greatest day', () => {
  expect(newestEntry(entries)?.amountMinor).toBe(3n);
  expect(newestEntry([])).toBeNull();
});
