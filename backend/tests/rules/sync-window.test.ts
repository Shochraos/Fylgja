import { expect, test } from 'bun:test';
import { syncWindow } from '../../src/banking/sync-window';

test('an account without a checkpoint reads from 88 days back, one day inside the 90-day lookback that counts today, up to yesterday, across month, leap and year ends', () => {
  expect(syncWindow(null, '2026-03-15')).toEqual({ from: '2025-12-17', to: '2026-03-14' });
  expect(syncWindow(null, '2026-03-01')).toEqual({ from: '2025-12-03', to: '2026-02-28' });
  expect(syncWindow(null, '2024-03-01')).toEqual({ from: '2023-12-04', to: '2024-02-29' });
  expect(syncWindow(null, '2026-01-01')).toEqual({ from: '2025-10-05', to: '2025-12-31' });
});

test('an account with a checkpoint up to the limit reads from its checkpoint day', () => {
  expect(syncWindow('2026-03-10', '2026-03-15')).toEqual({ from: '2026-03-10', to: '2026-03-14' });
  expect(syncWindow('2025-12-17', '2026-03-15')).toEqual({ from: '2025-12-17', to: '2026-03-14' });
  expect(syncWindow('2025-12-30', '2026-01-01')).toEqual({ from: '2025-12-30', to: '2025-12-31' });
});

test('a checkpoint older than the limit gives a window that starts after it', () => {
  const through = '2025-12-16';
  const window = syncWindow(through, '2026-03-15');
  expect(window).toEqual({ from: '2025-12-17', to: '2026-03-14' });
  expect(window.from > through).toBe(true);
});

test('a checkpoint after yesterday, as after the clock went back, gives a window that ends before it starts', () => {
  const window = syncWindow('2026-03-15', '2026-03-15');
  expect(window).toEqual({ from: '2026-03-15', to: '2026-03-14' });
  expect(window.from > window.to).toBe(true);
});
