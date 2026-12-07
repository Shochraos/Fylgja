import { manualAccountKindOf } from '../manual-accounts/manual-account-kind';
import { parseAccountName, parseAmount, parseCurrency, parseEntryDay, parsePaidIn } from '../manual-accounts/manual-input';
import type { ManualEntryFigures } from '../net-worth/figures';
import type { ManualAccountChange, NewManualAccount } from '../storage/postgres-manual-accounts';
import type { BatchEntry } from '../storage/postgres-manual-entries';

interface AccountFields {
  readonly bankId?: string | null | undefined;
  readonly displayName?: unknown;
  readonly kind?: unknown;
  readonly currency?: unknown;
}

interface AmountFields {
  readonly amountMinor?: unknown;
  readonly paidInMinor?: unknown;
}

interface BatchFields {
  readonly day?: unknown;
  readonly entries: readonly (AmountFields & { readonly accountId: string })[];
}

type Figures = { readonly amountMinor: bigint; readonly paidInMinor: bigint | null } | { readonly reason: 'amountInvalid' };

function figuresOf(body: AmountFields): Figures {
  const amount = parseAmount(body.amountMinor);
  if ('reason' in amount) return amount;
  if (body.paidInMinor === undefined || body.paidInMinor === null) return { amountMinor: amount.amountMinor, paidInMinor: null };
  const paidIn = parsePaidIn(body.paidInMinor);
  return 'reason' in paidIn ? paidIn : { amountMinor: amount.amountMinor, paidInMinor: paidIn.paidInMinor };
}

export function newAccountInput(
  body: AccountFields,
): { readonly input: NewManualAccount } | { readonly reason: 'displayNameInvalid' | 'kindInvalid' | 'currencyInvalid' } {
  const name = parseAccountName(body.displayName);
  if ('reason' in name) return name;
  const kind = manualAccountKindOf(body.kind);
  if (kind === null) return { reason: 'kindInvalid' };
  const currency = parseCurrency(body.currency);
  if ('reason' in currency) return currency;
  return { input: { bankId: body.bankId ?? null, displayName: name.displayName, kind, currency: currency.currency } };
}

export function accountChangeInput(
  body: Omit<AccountFields, 'bankId' | 'currency'>,
): { readonly change: ManualAccountChange } | { readonly reason: 'displayNameInvalid' | 'kindInvalid' } {
  const name = body.displayName === undefined ? undefined : parseAccountName(body.displayName);
  if (name !== undefined && 'reason' in name) return name;
  const kind = body.kind === undefined ? undefined : manualAccountKindOf(body.kind);
  if (kind === null) return { reason: 'kindInvalid' };
  return { change: { ...(name === undefined ? {} : { displayName: name.displayName }), ...(kind === undefined ? {} : { kind }) } };
}

export function entryInput(body: AmountFields, day: string): { readonly entry: ManualEntryFigures } | { readonly reason: 'amountInvalid' } {
  const figures = figuresOf(body);
  return 'reason' in figures ? figures : { entry: { day, ...figures } };
}

export function batchInput(
  body: BatchFields,
  today: string,
): { readonly day: string; readonly entries: readonly BatchEntry[] } | { readonly reason: 'dayInvalid' | 'amountInvalid' } {
  const day = parseEntryDay(body.day, today);
  if ('reason' in day) return day;
  const entries: BatchEntry[] = [];
  for (const entry of body.entries) {
    const figures = figuresOf(entry);
    if ('reason' in figures) return figures;
    entries.push({ accountId: entry.accountId, ...figures });
  }
  return { day: day.day, entries };
}
