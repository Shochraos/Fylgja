import { z } from 'zod';
import { type AccountKind, accountKinds } from '../banking/account-kind';
import { parseDisplayLabel } from '../banking/display-label';
import { bankKinds, entryKinds } from '../banking/listed-entry';

const accountKind = z.enum(accountKinds);

export const trackAccountBody = z.strictObject({
  iban: z.unknown().optional(),
  displayName: z.unknown().optional(),
  kind: z.unknown().optional(),
});

export const trackDepotBody = z.strictObject({ depotNumber: z.unknown().optional(), displayName: z.unknown().optional() });

export const accountChangeBody = z.strictObject({ displayName: z.unknown().optional(), kind: z.unknown().optional() });

export const depotChangeBody = z.strictObject({ displayName: z.unknown().optional() });

export const trackedResponse = z.object({ id: z.string() });

export const listingResponse = z.object({
  listedAt: z.iso.datetime().nullable(),
  entries: z.array(
    z.object({
      position: z.number().int(),
      entryKind: z.enum(entryKinds),
      iban: z.string().nullable(),
      depotNumber: z.string().nullable(),
      currency: z.string().nullable(),
      bankKind: z.enum(bankKinds).nullable(),
      supported: z.boolean(),
      tracked: z.boolean(),
    }),
  ),
});

export function chosenKind(value: unknown): AccountKind | undefined | 'kindInvalid' {
  if (value === undefined) return undefined;
  const parsed = accountKind.safeParse(value);
  return parsed.success ? parsed.data : 'kindInvalid';
}

export function changedName(value: unknown): string | undefined | 'displayNameInvalid' {
  if (value === undefined) return undefined;
  return parseDisplayLabel(value) ?? 'displayNameInvalid';
}
