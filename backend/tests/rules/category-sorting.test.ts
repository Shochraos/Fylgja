import { expect, test } from 'bun:test';
import { questionOf, type SortedBooking, type SortedPayees, sortedPayees } from '../../src/categories/sorted-payees';
import { type ModelAnswers, type OpenBooking, sortingDecisions } from '../../src/categories/sorting-decisions';

const [food, rent, transfer] = ['category-food', 'category-rent', 'category-transfer'];

let created = 0;

function booking(counterparty: string | null, categoryId: string, change: Partial<SortedBooking> = {}): SortedBooking {
  created += 1;
  const id = `booking-${String(created).padStart(6, '0')}`;
  return { id, day: '2026-01-05', categoryId, amountMinor: -1234n, counterparty, description: null, ...change };
}

function open(id: string, counterparty: string | null, change: Partial<OpenBooking> = {}): OpenBooking {
  return { id, maySet: true, amountMinor: -500n, counterparty, description: null, ...change };
}

function payeesNamed(names: readonly string[], categoryOf: (index: number) => string): SortedBooking[] {
  return names.map((name, index) => booking(name, categoryOf(index)));
}

const letters = Array.from({ length: 26 }, (_, index) => String.fromCharCode(97 + index));

test('a payee is a direction and a name, on whatever account and with whatever digits', () => {
  const payees = sortedPayees([
    booking('Alpha Shop 12', food),
    booking('ALPHA shop 7', food),
    booking('Alpha Shop', rent, { amountMinor: 900n }),
    booking(null, rent, { description: 'Beta Rent' }),
  ]);
  expect(payees.count).toBe(3);
  expect(payees.categoryOf('-|alpha shop')).toBe(food);
  expect(payees.categoryOf('+|alpha shop')).toBe(rent);
  expect(payees.categoryOf('-|beta rent')).toBe(rent);
  expect(payees.categoryOf('+|beta rent')).toBeUndefined();
});

test('a payee with two categories names none and trains both by their share, each with its own newest booking', () => {
  const rows = [
    booking('Gamma', food, { day: '2026-01-05', description: 'old', amountMinor: -1n }),
    booking('Gamma', food, { day: '2026-03-05', description: 'first of the day', amountMinor: -2n }),
    booking('Gamma', food, { day: '2026-03-05', description: 'last of the day', amountMinor: -255n }),
    booking('Gamma', rent, { day: '2026-02-05', description: 'other', amountMinor: -256n }),
  ];
  const payees = sortedPayees(rows);
  expect(payees.count).toBe(1);
  expect(payees.categoryOf('-|gamma')).toBeUndefined();
  const examples = [
    { payee: 'gamma', label: food, text: 'gamma last of the day', out: true, size: 8, weight: 0.75 },
    { payee: 'gamma', label: rent, text: 'gamma other', out: true, size: 9, weight: 0.25 },
  ];
  expect(payees.examples).toEqual(examples);
  expect(sortedPayees([...rows].reverse()).examples).toEqual(examples);
});

test('a purchase and a refund of one shop are two payees with one name for the model, in a fixed order', () => {
  const rows = [
    booking('Shop 1', food),
    booking(null, food, { description: 'Alpha' }),
    booking('Shop 2', rent, { amountMinor: 900n }),
    booking('Alpha', rent, { amountMinor: 900n }),
  ];
  const { count, examples } = sortedPayees(rows);
  expect(count).toBe(4);
  expect(examples.map(({ payee, out, weight }) => `${payee} ${out} ${weight}`)).toEqual([
    'alpha false 1',
    'shop false 1',
    'alpha true 1',
    'shop true 1',
  ]);
  expect(sortedPayees([...rows].reverse()).examples).toEqual(examples);
});

test('a booking without an amount or a name is neither an example nor a match', () => {
  const payees = sortedPayees([
    booking('Alpha', food, { amountMinor: 0n }),
    booking(null, food),
    booking('4711', food, { description: 'words' }),
  ]);
  expect([payees.count, payees.examples]).toEqual([0, []]);
  const known = sortedPayees([booking('Alpha', food)]);
  const nameless = [open('zero', 'Alpha', { amountMinor: 0n }), open('empty', null), open('digits', '4711')];
  expect(sortingDecisions(nameless, known, undefined, transfer)).toEqual({ set: [], suggested: [] });
});

test('a question joins both normalised texts and gives the direction and the bit length of the amount', () => {
  const question = (amountMinor: bigint, counterparty: string | null, description: string | null) =>
    questionOf({ amountMinor, counterparty, description });
  expect(question(-1n, 'Delta-Shop 12', 'Order 99/A')).toEqual({ text: 'delta shop order a', out: true, size: 1 });
  expect(question(1024n, null, 'Pay')).toEqual({ text: 'pay', out: false, size: 11 });
  expect(question(-(2n ** 60n), 'Delta', '123')).toEqual({ text: 'delta', out: true, size: 61 });
  expect(question(0n, null, null)).toEqual({ text: '', out: false, size: 0 });
});

test('the newest 1,000 payees train, in one order whatever order the rows arrive in', () => {
  const names = letters.flatMap((a) => letters.flatMap((b) => letters.slice(0, 2).map((c) => a + b + c))).slice(0, 1002);
  const [oldest = '', sameDay = ''] = names;
  const rows = names.map((name, index) => booking(name, index % 2 === 0 ? food : rent, { day: index < 3 ? '2026-01-04' : '2026-01-05' }));
  const { count, examples } = sortedPayees(rows);
  expect(count).toBe(1002);
  expect(examples.map(({ payee }) => payee)).toEqual(names.filter((name) => name !== oldest && name !== sameDay).sort());
  expect(sortedPayees([...rows].reverse()).examples).toEqual(examples);
});

test('the model may run from 20 sorted payees in two categories on', () => {
  const trains = (count: number, categoryOf: (index: number) => string) =>
    sortedPayees(payeesNamed(letters.slice(0, count), categoryOf)).mayTrain;
  const both = (index: number) => (index === 0 ? rent : food);
  expect([trains(19, both), trains(20, both), trains(20, () => food)]).toEqual([false, true, false]);
});

const payees: SortedPayees = sortedPayees([
  booking('Known', food),
  booking('Moved', transfer),
  booking('Mixed', food),
  booking('Mixed', rent),
]);

function decided(bookings: readonly OpenBooking[], limits: ModelAnswers['limits'], label = food, confidence = 0.8) {
  const answers = new Map(bookings.map(({ id }) => [id, { label, confidence }]));
  const { set, suggested } = sortingDecisions(bookings, payees, { limits, answers }, transfer);
  return { set: set.map(({ categoryId, source }) => `${categoryId} ${source}`), suggested: suggested.map(({ categoryId }) => categoryId) };
}

test.each([
  ['a known payee is set', open('a', 'Known'), {}, { set: [`${food} payee`], suggested: [] }],
  ['a known payee moves money', open('a', 'Moved'), {}, { set: [`${transfer} payee`], suggested: [] }],
  ['a known payee of an older booking', open('a', 'Known', { maySet: false }), {}, { set: [], suggested: [food] }],
  ['the model at its set limit', open('a', 'New'), { set: 0.8 }, { set: [`${food} model`], suggested: [] }],
  ['the model on a payee with two categories', open('a', 'Mixed'), { set: 0.8 }, { set: [`${food} model`], suggested: [] }],
  ['the model below its set limit', open('a', 'New'), { set: 0.81 }, { set: [], suggested: [food] }],
  ['the model without a set limit', open('a', 'New'), { set: null }, { set: [], suggested: [food] }],
  ['the model on an older booking', open('a', 'New', { maySet: false }), { set: 0.8 }, { set: [], suggested: [food] }],
  ['the model at its suggest limit', open('a', 'New'), { suggest: 0.8 }, { set: [], suggested: [food] }],
  ['the model below its suggest limit', open('a', 'New'), { suggest: 0.81 }, { set: [], suggested: [] }],
  ['the model without a suggest limit', open('a', 'New'), { suggest: null }, { set: [], suggested: [] }],
] as const)('%s', (_, asked, limits, expected) => {
  expect(decided([asked], { set: null, suggest: 0.5, ...limits })).toEqual({ set: [...expected.set], suggested: [...expected.suggested] });
});

test('the model only ever suggests Transfer, and without a model known payees are sorted alone', () => {
  expect(decided([open('a', 'New')], { set: 0.5, suggest: 0.5 }, transfer, 1)).toEqual({ set: [], suggested: [transfer] });
  expect(sortingDecisions([open('a', 'Known'), open('b', 'New')], payees, undefined, undefined)).toEqual({
    set: [{ bookingId: 'a', categoryId: food, source: 'payee' }],
    suggested: [],
  });
});
