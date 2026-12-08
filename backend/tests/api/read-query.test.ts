import { expect, test } from 'bun:test';
import { balanceQuery, bookingQuery, itemIdParam, runQuery, statementListQuery, statementParam } from '../../src/http/read-query';
import { encodeBookingCursor } from '../../src/read-api/booking-cursor';

const itemId = '00000000-0000-4000-8000-000000000001';

test('the booking limit defaults to 100, accepts 1 to 500 and refuses the rest', () => {
  expect(bookingQuery.parse({}).limit).toBe(100);
  expect(bookingQuery.parse({ limit: '1' }).limit).toBe(1);
  expect(bookingQuery.parse({ limit: '500' }).limit).toBe(500);
  for (const limit of ['0', '501', '', '-1', '1.5', '01', 'abc', '1e2', ' 5', '99999']) {
    expect(`${limit} ${bookingQuery.safeParse({ limit }).success}`).toBe(`${limit} false`);
  }
});

test('run and statement limits default to 20 and stop at 100', () => {
  for (const schema of [runQuery, statementListQuery]) {
    expect(schema.parse({})).toEqual({ limit: 20 });
    expect(schema.parse({ limit: '100' })).toEqual({ limit: 100 });
    for (const limit of ['0', '101', 'x']) expect(schema.safeParse({ limit }).success).toBe(false);
  }
});

test('a repeated query key counts with its first value, as URLSearchParams.get did', () => {
  expect(runQuery.parse({ limit: ['5', '999'] })).toEqual({ limit: 5 });
  expect(runQuery.safeParse({ limit: ['999', '5'] }).success).toBe(false);
  expect(balanceQuery.parse({ from: ['2026-01-01', 'x'] })).toEqual({ from: '2026-01-01' });
});

test('date ranges accept optional calendar dates in order', () => {
  expect(balanceQuery.parse({})).toEqual({});
  expect(balanceQuery.parse({ from: '2026-01-01' })).toEqual({ from: '2026-01-01' });
  expect(balanceQuery.parse({ from: '2026-01-01', to: '2026-01-01' })).toEqual({ from: '2026-01-01', to: '2026-01-01' });
  expect(bookingQuery.parse({ from: '2026-01-01', to: '2026-01-02' })).toEqual({ from: '2026-01-01', to: '2026-01-02', limit: 100 });
});

test('date ranges refuse invalid dates and from after to', () => {
  for (const query of [
    { from: '2026-02-30' },
    { to: 'yesterday' },
    { from: '' },
    { from: '2026-01-02', to: '2026-01-01' },
    { to: '2026-01-01T00:00:00Z' },
  ]) {
    expect(`${JSON.stringify(query)} ${balanceQuery.safeParse(query).success}`).toBe(`${JSON.stringify(query)} false`);
    expect(bookingQuery.safeParse(query).success).toBe(false);
  }
});

test('a booking cursor decodes to its position or refuses a tampered value', () => {
  const position = { bookingDate: '2026-01-31', id: 'f'.repeat(64) };
  const cursor = encodeBookingCursor(position);
  expect(bookingQuery.parse({ cursor }).cursor).toEqual(position);
  const injected = Buffer.from(JSON.stringify({ d: '2026-01-01', i: "x' or '1'='1" })).toString('base64url');
  for (const text of [injected, cursor.slice(1), '', "'"]) expect(bookingQuery.safeParse({ cursor: text }).success).toBe(false);
});

test('an item id is any hyphenated hex UUID', () => {
  for (const id of [itemId, '00000000-0000-0000-0000-000000000000', 'ABCDEF01-2345-6789-abcd-ef0123456789']) {
    expect(itemIdParam.safeParse({ id }).data).toEqual({ id });
  }
  for (const id of ['not-a-uuid', '', '00000000000040008000000000000001', ` ${itemId}`]) {
    expect(itemIdParam.safeParse({ id }).success).toBe(false);
  }
});

test('a statement id is a positive integer of at most 15 digits', () => {
  expect(statementParam.parse({ id: itemId, statementId: '1' })).toEqual({ id: itemId, statementId: 1 });
  expect(statementParam.parse({ id: itemId, statementId: '123456789012345' }).statementId).toBe(123_456_789_012_345);
  for (const statementId of ['', '0', '-1', '01', '1.0', 'abc', '1234567890123456']) {
    expect(`${statementId} ${statementParam.safeParse({ id: itemId, statementId }).success}`).toBe(`${statementId} false`);
  }
  expect(statementParam.safeParse({ id: 'x', statementId: '1' }).success).toBe(false);
});
