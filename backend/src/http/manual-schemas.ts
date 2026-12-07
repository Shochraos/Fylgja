import { z } from 'zod';
import { manualAccountKinds } from '../manual-accounts/manual-account-kind';
import { manualLimits } from '../manual-accounts/manual-limits';
import { sharedBy } from './read-schemas';

const batchEntry = z.strictObject({ accountId: z.guid(), amountMinor: z.unknown().optional(), paidInMinor: z.unknown().optional() });

function distinctAccounts(entries: readonly { readonly accountId: string }[]): boolean {
  return new Set(entries.map((entry) => entry.accountId.toLowerCase())).size === entries.length;
}

export const manualBankBody = z.strictObject({ name: z.unknown().optional() });

export const manualBatchBody = z.strictObject({
  day: z.unknown().optional(),
  entries: z.array(batchEntry).min(1).max(manualLimits.entriesPerBatch).refine(distinctAccounts),
});

export const manualAccountBody = z.strictObject({
  bankId: z.guid().nullable().optional(),
  displayName: z.unknown().optional(),
  kind: z.unknown().optional(),
  currency: z.unknown().optional(),
});

export const manualAccountChangeBody = z.strictObject({ displayName: z.unknown().optional(), kind: z.unknown().optional() });

export const manualEntryBody = z.strictObject({ amountMinor: z.unknown().optional(), paidInMinor: z.unknown().optional() });

export const manualEntryParam = z.object({ id: z.guid(), day: z.iso.date() });

const amountMinor = z.string().regex(/^(0|-?[1-9][0-9]*)$/);

const manualEntry = z.object({ day: z.iso.date(), amountMinor, paidInMinor: amountMinor.nullable() });

export const createdManualResponse = z.object({ id: z.string() });

export const manualListingResponse = z.object({
  banks: z.array(z.object({ id: z.string(), name: z.string() })),
  accounts: z.array(
    z.object({
      id: z.string(),
      role: z.enum(['owner', 'viewer']),
      sharedBy,
      bankId: z.string().nullable(),
      displayName: z.string(),
      kind: z.enum(manualAccountKinds),
      currency: z.string(),
      latest: manualEntry.nullable(),
    }),
  ),
});

export const manualEntriesResponse = z.object({ entries: z.array(manualEntry) });
