import { expect, test } from 'bun:test';
import { createIngReader } from '../src/banking/fints/ing-reader';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, lastDayWindow, privateCanary } from '../src/banking/fints/fake-ing-bank';

test.each(['mt940', 'camt'] as const)('%s: reads all booked pages and the independently returned balance', async format => {
  const bank = fakeIngBank('initial', format);
  const read = createIngReader(fakeIng, bank.exchange, fakeNow);
  expect(bank.seen).toEqual([]);
  const result = await read(fakeWindow);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(result.bookings.map(({ bookingDate, valueDate, amountMinor, currency, entryStatus }) =>
    [bookingDate, valueDate, amountMinor, currency, entryStatus])).toEqual([
    ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
    ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
  ]);
  expect(result.balance).toEqual({ kind: 'booked', amountMinor: 8000n, currency: 'EUR', observedAt: '2026-02-01T12:34:56.000Z' });
  expect(bank.synchronizedIds).toEqual(['0']);
  expect(bank.seen.filter(order => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual(format === 'mt940'
    ? ['HKKAZ', 'HKKAZ:next', 'HKSAL'] : ['HKCAZ', 'HKCAZ:next', 'HKSAL']);
  for (const privateValue of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) {
    expect(result.session).not.toContain(privateValue);
  }
});

test('refreshes capabilities in a new reader without requesting another system ID', async () => {
  const first = await createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow)(fakeWindow);
  expect(first.kind).toBe('complete');
  if (first.kind !== 'complete') return;
  const bank = fakeIngBank('repeat');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow, first.session);
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') return;
  expect(bank.seen).not.toContain('HKSYN');
  expect(bank.synchronizedIds).toEqual(['FAKE-ING-SYSTEM']);
  expect(result.bookings.map(booking => booking.amountMinor)).toEqual([-1234n, -1234n, 1n]);
});

test('does not use a URL advertised in bank parameters for later requests', async () => {
  const bank = fakeIngBank('redirect-bpd');
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result.kind).toBe('complete');
  expect(bank.seen).toContain('HKSAL');
});

test('rejects another profile, altered session and invalid windows before transport', async () => {
  const first = await createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow)(fakeWindow);
  expect(first.kind).toBe('complete');
  if (first.kind !== 'complete') return;
  const bank = fakeIngBank('initial');
  const read = createIngReader(fakeIng, bank.exchange, fakeNow);
  const badSession = first.session.replace('FAKE-ING-SYSTEM', 'ALTERED-SYSTEM');
  expect(badSession).not.toBe(first.session);
  for (const [window, session] of [
    [{ ...fakeWindow, accountKey: 'wrong' }, first.session],
    [{ ...fakeWindow, to: '2026-02-01' }, undefined],
    [{ ...fakeWindow, from: '2025-10-01' }, undefined],
    [{ ...fakeWindow, from: '2026-01-32' }, undefined],
    [{ ...fakeWindow, from: '2026-01-01\n' }, undefined],
    [{ ...fakeWindow, from: '2026-02-01' }, undefined],
    [fakeWindow, badSession],
    [fakeWindow, '[]'],
  ] as const) {
    expect(await read(window, session)).toEqual({ kind: 'failed', authRejected: false });
  }
  const other = createIngReader({ ...fakeIng, productId: 'DIFFERENT-SYNTHETIC-PRODUCT' }, bank.exchange, fakeNow);
  expect(await other(fakeWindow, first.session)).toEqual({ kind: 'failed', authRejected: false });
  expect(bank.seen).toEqual([]);
});

test.each(['mt940', 'camt'] as const)('%s: a reconciled empty statement is not a missing statement', async format => {
  const result = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', bookings: [] });
});

test.each(['missing', 'repeated-mark', 'uncorrelated', 'unclear-empty', 'bad-amount', 'bad-booking-date', 'wrong-account'] as const)(
  'does not return a batch after %s', async scenario => {
    const bank = fakeIngBank(scenario);
    expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete' });
    expect(bank.seen).not.toContain('HKSAL');
  },
);

test.each(['wrong-balance', 'stale-balance', 'unclosed'] as const)('does not complete a read after %s', async scenario => {
  const bank = fakeIngBank(scenario);
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'failed', authRejected: false });
});

test.each([
  ['challenge', { kind: 'actionRequired' }],
  ['rejected', { kind: 'failed', authRejected: true }],
  ['init-rejected', { kind: 'failed', authRejected: true }],
] as const)('stops without another request after %s', async (scenario, expected) => {
  const bank = fakeIngBank(scenario);
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual(expected);
  expect(bank.seen.at(-1)).toBe(scenario === 'init-rejected' ? 'HKSYN' : 'HKKAZ:next');
});

test.each(['mt940', 'camt'] as const)('%s: refuses a reconciled statement that does not cover the requested end date', async format => {
  const bank = fakeIngBank('early-close', format);
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete' });
  expect(bank.seen).not.toContain('HKSAL');
});

test('refuses a repeated report even with a valid continuation sequence', async () => {
  const bank = fakeIngBank('duplicate-report');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(lastDayWindow)).toEqual({ kind: 'incomplete' });
  expect(bank.seen).toContain('HKKAZ:next');
  expect(bank.seen).not.toContain('HKSAL');
});

test('accepts a later SEPA discovery response when it confirms the selected account', async () => {
  const bank = fakeIngBank('sepa-refresh');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toMatchObject({ kind: 'complete' });
  expect(bank.seen).toContain('HKSPA');
});

test('stops before a statement order when later SEPA discovery conflicts with the selected account', async () => {
  const bank = fakeIngBank('sepa-conflict');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete' });
  expect(bank.seen.at(-1)).toBe('HKSPA');
});

test.each(['uncorrelated-auth', 'wrong-message-ref'] as const)('does not trust mismatched reply correlation: %s', async scenario => {
  const bank = fakeIngBank(scenario);
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete' });
  expect(bank.seen.at(-1)).toBe('HKKAZ:next');
});

test('never sends an order using a system ID received without an active synchronization request', async () => {
  const bank = fakeIngBank('unrequested-system-id');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete' });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND', 'HKIDN']);
});

test('rejects a synchronization result referencing a different segment before ending the dialogue', async () => {
  const bank = fakeIngBank('wrong-system-ref');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'failed', authRejected: false });
  expect(bank.seen).toEqual(['HKSYN']);
});

test('does not place balance or statement orders for a savings product', async () => {
  const bank = fakeIngBank('savings');
  expect(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'failed', authRejected: false });
  expect(bank.seen).toEqual(['HKSYN', 'HKEND']);
});
