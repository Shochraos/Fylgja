import { expect, test } from 'bun:test';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, lastDayWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import type { FailureReason, ReadResult, ReadWindow } from '../../src/banking/fints/types';
import { editedBank, editFirstBinary, changed as replace } from '../fixtures/ing-wire';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const incomplete = (reason: FailureReason) => ({ kind: 'incomplete', reason }) as const;

function complete(result: ReadResult): asserts result is Extract<ReadResult, { kind: 'complete' }> {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') throw new Error('Synthetic ING read did not complete');
}

test('refuses a repeated report even with a valid continuation sequence', async () => {
  const bank = fakeIngBank('duplicate-report');
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(lastDayWindow)).toEqual({
    kind: 'incomplete',
    reason: 'statementSequenceBroken',
  });
  expect(bank.seen).toContain('HKKAZ:next');
  expect(bank.seen).not.toContain('HKSAL');
});

test('refuses a purchase replayed in the next daily statement of a continuation page', async () => {
  const bank = fakeIngBank('repeat');
  let edited = false;
  const replayed = (wire: string) => {
    const prefix = /'HIKAZ:[^+]+\+@(\d+)@/.exec(wire);
    if (!prefix) return wire;
    const start = prefix.index + prefix[0].length;
    const end = start + Number(prefix[1]);
    const payload = wire.slice(start, end);
    const changed = payload
      .replace(':61:2601300129C0,01NMSCNONREF', ':61:2601070106D12,34NMSCNONREF')
      .replace(':62F:C260131EUR75,33', ':62F:C260131EUR62,98');
    if (changed === payload) throw new Error('Fixture replay edit did not change data');
    edited = true;
    const head = wire.slice(0, start - `@${prefix[1]}@`.length);
    const reply = `${head}@${changed.length}@${changed}${wire.slice(end)}`;
    return reply.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(reply.length).padStart(12, '0')}`);
  };
  const result = await createIngReader(
    fakeIng,
    async (url, wire) => {
      const reply = await bank.exchange(url, wire);
      return wire.includes('PAGE?+2') ? replayed(reply) : reply;
    },
    fakeNow,
  )(fakeWindow);
  expect(edited).toBe(true);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'statementSequenceBroken' });
  expect(bank.seen).not.toContain('HKSAL');
});

const dayReport = (reference: string, number: string, open: string, entries: readonly string[], close: string) => [
  `:20:${reference}`,
  ':25:50010517/0000000042',
  `:28C:${number}`,
  `:60F:C${open}`,
  ...entries,
  `:62F:C${close}`,
  '-',
];
const netZero = [':61:2601310131D12,34NMSCNONREF', ':61:2601310131C12,34NMSCNONREF'];
async function readPortion(lines: readonly string[], window: ReadWindow) {
  const { exchange, state } = editedBank(
    'empty',
    (reply) => (reply.includes("'HIKAZ:") ? editFirstBinary(reply, () => `${lines.join('\r\n')}\r\n`) : reply),
    'mt940',
    window,
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(window);
  expect(state.edits).toBeGreaterThan(0);
  if (result.kind !== 'complete') expectSafeDiagnostic(result);
  return result;
}

test('MT940 refuses a repeated statement with a new reference within one portion', async () => {
  const report = dayReport('One-day report', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00');
  const single = await readPortion(report, lastDayWindow);
  complete(single);
  expect(single.bookings.map((booking) => booking.amountMinor)).toEqual([-1234n, 1234n]);
  const repeated = await readPortion(
    [...report, ...dayReport('Other reference', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00')],
    lastDayWindow,
  );
  expectSafeDiagnostic(repeated).toEqual(incomplete('statementSequenceBroken'));
});

test('MT940 refuses a repeated statement that spells the account as its IBAN within one portion', async () => {
  const report = dayReport('One-day report', '00001/1', '260131EUR100,00', netZero, '260131EUR100,00');
  const iban = report.map((line) => (line.startsWith(':25:') ? `:25:${fakeIng.iban}` : line));
  expectSafeDiagnostic(await readPortion([...report, ...iban], lastDayWindow)).toEqual(incomplete('statementSequenceBroken'));
  const alone = await readPortion(iban, lastDayWindow);
  complete(alone);
  expect(alone.bookings).toHaveLength(2);
});

test.each([
  ['a new reference', (payload: string) => replace(payload, ':20:One-day report', ':20:Second report')],
  ['the IBAN instead of the account number', (payload: string) => replace(payload, ':25:50010517/0000000042', `:25:${fakeIng.iban}`)],
  [
    'a new reference and the IBAN',
    (payload: string) =>
      replace(replace(payload, ':20:One-day report', ':20:Second report'), ':25:50010517/0000000042', `:25:${fakeIng.iban}`),
  ],
] as const)('MT940 refuses a repeated statement with %s in the next portion', async (_name, change) => {
  const bank = fakeIngBank('duplicate-report');
  let edited = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      if (!request.includes('PAGE?+2')) return response;
      edited = true;
      return editFirstBinary(response, change);
    },
    fakeNow,
  )(lastDayWindow);
  expect(edited).toBe(true);
  expectSafeDiagnostic(result).toEqual(incomplete('statementSequenceBroken'));
});

test.each(['Example archive', 'Next archive'])(
  'MT940 accepts consecutive days that repeat the statement number, the second with reference %s',
  async (reference) => {
    const window = { ...fakeWindow, from: '2026-01-30' };
    const first = dayReport('Example archive', '00001/1', '260130EUR100,00', [':61:2601300130D12,34NMSCNONREF'], '260130EUR87,66');
    const second = dayReport(reference, '00001/1', '260130EUR87,66', [':61:2601310131D12,34NMSCNONREF'], '260131EUR75,32');
    const result = await readPortion([...first, ...second], window);
    complete(result);
    expect(result.bookings.map(({ bookingDate, amountMinor }) => [bookingDate, amountMinor])).toEqual([
      ['2026-01-30', -1234n],
      ['2026-01-31', -1234n],
    ]);
  },
);

test('MT940 keeps identical purchases within one statement', async () => {
  const purchase = ':61:2601310131D12,34NMSCNONREF';
  const result = await readPortion(
    dayReport('One-day report', '00001/1', '260131EUR100,00', [purchase, purchase], '260131EUR75,32'),
    lastDayWindow,
  );
  complete(result);
  expect(result.bookings.map(({ bookingDate, amountMinor }) => [bookingDate, amountMinor])).toEqual([
    ['2026-01-31', -1234n],
    ['2026-01-31', -1234n],
  ]);
});

const pair = (day: string, text: string) => [
  `:61:2601${day}01${day}D12,34NMSCNONREF`,
  `:86:106?20${text}`,
  `:61:2601${day}01${day}C12,34NMSCNONREF`,
  `:86:166?20${text}`,
];
const replayWindow = { ...fakeWindow, from: '2026-01-30' };

test.each([
  ['a new statement number', '00002/1', 'Fixture shop'],
  ['a repeated statement number', '00001/1', 'Fixture shop'],
  ['a changed description', '00002/1', 'Changed text'],
] as const)('MT940 refuses a day pair replayed in the next daily statement with %s', async (_name, number, text) => {
  const first = dayReport('STARTUMS', '00001/1', '260129EUR100,00', pair('30', 'Fixture shop'), '260130EUR100,00');
  const alone = await readPortion([...first, ...dayReport('STARTUMS', number, '260130EUR100,00', [], '260131EUR100,00')], replayWindow);
  complete(alone);
  expect(alone.bookings).toHaveLength(2);
  const replay = dayReport('STARTUMS', number, '260130EUR100,00', pair('30', text), '260131EUR100,00');
  expectSafeDiagnostic(await readPortion([...first, ...replay], replayWindow)).toEqual(incomplete('statementSequenceBroken'));
});

test.each([
  ['booking dates', ':61:2601310131D12,34NMSCNONREF', ['2026-01-31', '2026-01-31', -1234n]],
  ['value dates', ':61:2601310130D12,34NMSCNONREF', ['2026-01-30', '2026-01-31', -1234n]],
] as const)('MT940 keeps equal amounts in different statements on different %s', async (_name, second, expected) => {
  const first = dayReport('STARTUMS', '00001/1', '260129EUR100,00', [':61:2601300130D12,34NMSCNONREF'], '260130EUR87,66');
  const next = dayReport('STARTUMS', '00002/1', '260130EUR87,66', [second], '260131EUR75,32');
  const result = await readPortion([...first, ...next], replayWindow);
  complete(result);
  expect(result.bookings.map(({ bookingDate, valueDate, amountMinor }) => [bookingDate, valueDate, amountMinor])).toEqual([
    ['2026-01-30', '2026-01-30', -1234n],
    [...expected],
  ]);
});
