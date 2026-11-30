import type { FailureReason } from './types';
import { isFailureReason } from './types';

const challengeCodes = new Set([30, 3955, 3956, 3957]);
const authCodes = new Set([9340, 9930, 9941, 9942]);
const berlinDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });

export function isChallengeCode(code: number): boolean {
  return challengeCodes.has(code);
}

export function isAuthCode(code: number): boolean {
  return authCodes.has(code);
}

export type MismatchDetail =
  | 'orderReplyMissing'
  | 'orderReplyReference'
  | 'messageNumber'
  | 'dialogId'
  | 'messageReference'
  | 'feedbackReference'
  | 'challengeReference'
  | 'synchronizationUnrequested'
  | 'synchronizationReference'
  | 'dialogNotOpened'
  | 'continuationCount';

export class ValidationError extends Error {
  constructor(
    readonly reason: FailureReason,
    readonly detail?: MismatchDetail,
  ) {
    super();
  }
}

export function requireValid(condition: unknown, reason: FailureReason, detail?: MismatchDetail): asserts condition {
  if (!condition) throw new ValidationError(reason, detail);
}

export function failureDetail(error: unknown): MismatchDetail | undefined {
  return error instanceof ValidationError ? error.detail : undefined;
}

export function failureReason(error: unknown): FailureReason {
  const reason: unknown = error instanceof ValidationError ? error.reason : undefined;
  return isFailureReason(reason) ? reason : 'unexpectedError';
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.length !== 10) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isIngDate(value: unknown): value is string {
  return isCalendarDate(value) && value.startsWith('20');
}

export function accountDay(date: Date): string {
  const day = berlinDate.format(date);
  requireValid(isIngDate(day), 'invalidWindow');
  return day;
}

export function daysBefore(day: string, days: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

export function euroMinor(value: unknown, reason: FailureReason): bigint {
  requireValid(typeof value === 'string', reason);
  const match = value.match(/^(-?)(\d{1,18})(?:\.(\d{0,2}))?$/);
  requireValid(match?.[2], reason);
  const minor = BigInt(match[2] + (match[3] ?? '').padEnd(2, '0'));
  return match[1] === '-' ? -minor : minor;
}
