import { expect, test } from 'bun:test';
import { decodeBookingCursor, encodeBookingCursor } from '../../src/read-api/booking-cursor';

const id = 'a'.repeat(64);

function encoded(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

test('round-trips a booking date and id as opaque base64url', () => {
  const cursor = encodeBookingCursor({ bookingDate: '2026-01-31', id });
  expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(cursor).toBe(encoded({ d: '2026-01-31', i: id }));
  expect(decodeBookingCursor(cursor)).toEqual({ bookingDate: '2026-01-31', id });
});

test('refuses malformed or tampered cursors', () => {
  const valid = encodeBookingCursor({ bookingDate: '2026-01-31', id });
  const refused = [
    '',
    'not base64!',
    `${valid}=`,
    `${valid.slice(0, -1)}`,
    'A'.repeat(257),
    encoded('2026-01-31'),
    encoded(null),
    encoded([1, 2]),
    encoded({ d: '2026-02-30', i: id }),
    encoded({ d: '2026-1-3', i: id }),
    encoded({ d: '2026-01-31', i: 'x'.repeat(64) }),
    encoded({ d: '2026-01-31', i: `${id}' or 1=1 --` }),
    encoded({ d: '2026-01-31', i: 'A'.repeat(64) }),
    encoded({ d: '2026-01-31', i: 7 }),
    encoded({ d: '2026-01-31' }),
    encoded({ d: '2026-01-31', i: id, x: 1 }),
    Buffer.from('{"d":', 'utf8').toString('base64url'),
  ];
  for (const text of refused) expect(`${text} ${String(decodeBookingCursor(text))}`).toBe(`${text} invalidRequest`);
});
