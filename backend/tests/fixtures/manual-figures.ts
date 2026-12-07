import type { ManualEntryFigures } from '../../src/net-worth/figures';
import type { ManualFigures } from '../../src/storage/postgres-manual-reads';

export function manualEntry(day: string, amountMinor: bigint, paidInMinor: bigint | null = null): ManualEntryFigures {
  return { day, amountMinor, paidInMinor };
}

export function manualFigures(id: string, overrides: Partial<Omit<ManualFigures, 'latest'>> = {}): ManualFigures {
  const entries = overrides.entries ?? [];
  return {
    id,
    role: 'owner',
    bankId: null,
    displayName: id,
    accountKind: 'cash',
    currency: 'EUR',
    ...overrides,
    entries,
    latest: entries.at(-1) ?? null,
  };
}
