import type { FinTSTransport } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, lastDayWindow } from '../../src/banking/fints/fake-ing-bank';
import type { AccountSummary, DiagnosticEvent, Diagnostics } from '../../src/banking/fints/ing-reader';
import { createIngReader } from '../../src/banking/fints/ing-reader';

const scenarioNames = {
  initial: true,
  repeat: true,
  empty: true,
  'empty-period': true,
  'empty-period-booking': true,
  'empty-period-continued': true,
  'empty-period-balance': true,
  challenge: true,
  interrupted: true,
  malformed: true,
  rejected: true,
  'init-rejected': true,
  'login-refusal-undecodable': true,
  'init-garbage': true,
  'statement-undecodable': true,
  'login-rejected-with-zero-system-id': true,
  'init-rejected-with-zero-system-id': true,
  'uncorrelated-message-refusal': true,
  missing: true,
  'repeated-mark': true,
  uncorrelated: true,
  unclosed: true,
  'unclear-empty': true,
  'bad-amount': true,
  'bad-booking-date': true,
  'wrong-account': true,
  'wrong-balance': true,
  'stale-balance': true,
  'redirect-bpd': true,
  'early-close': true,
  'duplicate-report': true,
  'uncorrelated-auth': true,
  'wrong-message-ref': true,
  'literal-message-ref': true,
  'unrequested-system-id': true,
  'wrong-system-ref': true,
  'sepa-refresh': true,
  'sepa-conflict': true,
  'sepa-iban-only': true,
  'sepa-iban-absent': true,
  savings: true,
  'savings-without-orders': true,
  'fixed-deposit': true,
  'foreign-currency': true,
  'other-bank': true,
  'type-absent': true,
  'type-other': true,
  'type-absent-without-statements': true,
  'type-absent-without-balance': true,
  'type-absent-withdrawn': true,
  'checking-without-statements': true,
  'several-accounts': true,
  'no-pending': true,
  'pending-wrong-account': true,
  'pending-floor': true,
  'pending-sum': true,
  'pending-frame': true,
  'pending-bad-date': true,
} satisfies Record<IngScenario, true>;

const isScenario = (name: string): name is IngScenario => Object.hasOwn(scenarioNames, name);

export const scenarios = Object.keys(scenarioNames).filter(isScenario);
export type Format = 'mt940' | 'camt';
export type Wrap = (exchange: FinTSTransport) => FinTSTransport;

export const formatsFor = (scenario: IngScenario): readonly Format[] => (scenario === 'duplicate-report' ? ['mt940'] : ['mt940', 'camt']);

export const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));

export async function readWith(scenario: IngScenario, format: Format, diagnostics?: Diagnostics, wrap?: Wrap) {
  const bank = fakeIngBank(scenario, format);
  const window = scenario === 'duplicate-report' ? lastDayWindow : fakeWindow;
  const exchange = wrap ? wrap(bank.exchange) : bank.exchange;
  const result = await createIngReader(fakeIng, exchange, fakeNow, diagnostics)(window);
  return { result, seen: bank.seen };
}

export async function trace(scenario: IngScenario, format: Format = 'mt940', wrap?: Wrap) {
  const events: DiagnosticEvent[] = [];
  const { result, seen } = await readWith(
    scenario,
    format,
    (event) => {
      events.push(event);
    },
    wrap,
  );
  return { result, events, seen };
}

export const exchangeEvents = (events: readonly DiagnosticEvent[]) => events.flatMap((event) => (event.kind === 'exchange' ? [event] : []));
export const stageEvents = (events: readonly DiagnosticEvent[]) => events.filter((event) => event.kind === 'stage');
export const frameEvents = (events: readonly DiagnosticEvent[]) =>
  events.filter((event) => event.kind === 'mt940Frame' || event.kind === 'mt942Frame');

export function everyObjectFrozen(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  return Object.isFrozen(value) && Object.values(value).every(everyObjectFrozen);
}

export const withLength = (wire: string) =>
  wire.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(wire.length).padStart(12, '0')}`);

export const accountEvents = (events: readonly DiagnosticEvent[]) => events.flatMap((event) => (event.kind === 'account' ? [event] : []));
export const checking = {
  kind: 'account',
  type: 'CheckingAccount',
  typeRule: 'ok',
  iban: 'ok',
  currency: 'EUR',
  bank: 'ok',
  national: 'ok',
  orders: 'ok',
} as const;
export const untyped = { ...checking, type: 'absent' } as const;
export const savings = { ...checking, type: 'SavingsAccount' } as const;
export const failedFields = ({ kind: _kind, type: _type, orders: _orders, ...fields }: AccountSummary) =>
  Object.values(fields).filter((value) => value !== 'ok' && value !== 'EUR');
export const acceptedSummary = (scenario: IngScenario) => {
  if (scenario.startsWith('type-absent')) return untyped;
  if (scenario.startsWith('savings')) return savings;
  return scenario === 'checking-without-statements' ? { ...checking, orders: 'missing' } : checking;
};
export const orderExchanges = (events: readonly DiagnosticEvent[]) =>
  exchangeEvents(events).filter((event) => event.sent.some((segment) => /^HK(KAZ|CAZ|SAL)$/.test(segment.id)));
