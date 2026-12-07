import type { ManualEntryFigures } from '../../src/net-worth/figures';
import { newestEntry } from '../../src/net-worth/manual-balance';
import type { ManualFigures } from '../../src/storage/postgres-manual-reads';

export function manualEntry(day: string, amountMinor: bigint, paidInMinor: bigint | null = null): ManualEntryFigures {
  return { day, amountMinor, paidInMinor };
}

export function manualFigures(id: string, overrides: Partial<Omit<ManualFigures, 'latest'>> = {}): ManualFigures {
  const entries = overrides.entries ?? [];
  return {
    id,
    role: 'owner',
    sharedBy: null,
    bankId: null,
    displayName: id,
    accountKind: 'cash',
    currency: 'EUR',
    ...overrides,
    entries,
    latest: newestEntry(entries),
  };
}
