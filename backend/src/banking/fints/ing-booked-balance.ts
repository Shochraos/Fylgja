import { accountDay, euroMinor, isIngDate, isRecord, requireValid } from './checks';
import { matchesIdentity, type SelectedAccount } from './ing-account-match';
import type { BookedBalance } from './types';

export function dateDay(value: unknown): string | undefined {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : undefined;
}

export function bookedBalance(reply: unknown, account: SelectedAccount, end: string, receivedAt: Date): BookedBalance {
  requireValid(isRecord(reply) && matchesIdentity(reply.account, account), 'balanceInvalid');
  const { balance } = reply;
  requireValid(isRecord(balance) && isRecord(balance.amount), 'balanceInvalid');
  requireValid(reply.currency === 'EUR' && balance.amount.currency === 'EUR', 'balanceInvalid');
  const { creditDebit } = balance;
  requireValid(creditDebit === 'C' || creditDebit === 'D', 'balanceInvalid');
  const bankDay = dateDay(balance.date);
  requireValid(isIngDate(bankDay) && bankDay <= accountDay(receivedAt), 'balanceInvalid');
  requireValid(bankDay >= end, 'balanceBeforeWindowEnd');
  const minor = euroMinor(balance.amount.valueText, 'balanceInvalid');
  requireValid(minor >= 0n, 'balanceInvalid');
  return { kind: 'booked', amountMinor: creditDebit === 'D' ? -minor : minor, currency: 'EUR', observedAt: receivedAt.toISOString() };
}
