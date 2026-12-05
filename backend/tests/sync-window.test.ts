import { expect, test } from 'bun:test';
import { accountDay } from '../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../src/banking/fints/fake-ing-bank';
import { createIngConnection } from '../src/banking/fints/ing-connection';
import { syncWindow } from '../src/banking/sync-window';

test('an account without a checkpoint reads the last 90 days up to yesterday', () => {
  expect(syncWindow(null, '2026-03-15')).toEqual({ from: '2025-12-15', to: '2026-03-14' });
});

test('an account with a recent checkpoint reads from its checkpoint day', () => {
  expect(syncWindow('2026-03-10', '2026-03-15')).toEqual({ from: '2026-03-10', to: '2026-03-14' });
});

test('a checkpoint exactly at the limit reads from the checkpoint', () => {
  expect(syncWindow('2025-12-15', '2026-03-15')).toEqual({ from: '2025-12-15', to: '2026-03-14' });
});

test('a checkpoint older than the limit gives a window that starts after it', () => {
  const through = '2025-12-14';
  const window = syncWindow(through, '2026-03-15');
  expect(window).toEqual({ from: '2025-12-15', to: '2026-03-14' });
  expect(window.from > through).toBe(true);
});

test('the window crosses month boundaries', () => {
  expect(syncWindow(null, '2026-03-01')).toEqual({ from: '2025-12-01', to: '2026-02-28' });
  expect(syncWindow(null, '2024-03-01')).toEqual({ from: '2023-12-02', to: '2024-02-29' });
});

test('the window crosses year boundaries', () => {
  expect(syncWindow(null, '2026-01-01')).toEqual({ from: '2025-10-03', to: '2025-12-31' });
  expect(syncWindow('2025-12-30', '2026-01-01')).toEqual({ from: '2025-12-30', to: '2025-12-31' });
});

test('a checkpoint after yesterday, as after the clock went back, gives a window that ends before it starts and the read refuses it with invalidWindow before contacting the bank', async () => {
  const today = accountDay(fakeNow());
  const window = syncWindow(today, today);
  expect(window).toEqual({ from: today, to: '2026-01-31' });
  expect(window.from > window.to).toBe(true);
  const bank = fakeIngBank('initial');
  const profile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: [fakeIng] };
  const result = await createIngConnection(profile, bank.exchange, fakeNow).readAccount(fakeIng.accountKey, {
    accountKey: fakeIng.accountKey,
    ...window,
  });
  expect(result).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
  expect(bank.seen).toEqual([]);
});
