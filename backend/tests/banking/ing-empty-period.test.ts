import { expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeDepot, fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

type Format = 'mt940' | 'camt';
type Edit = (reply: string, request: string) => string;

const formats = ['mt940', 'camt'] as const;
const incomplete = { kind: 'incomplete', reason: 'unexpectedBankAnswer' } as const;
const failed = { kind: 'failed', authRejected: false, reason: 'unexpectedBankAnswer' } as const;
const emptyPeriod = '3010::No entries';
const depotProfile: IngLoginProfile = {
  productId: fakeIng.productId,
  userId: fakeIng.userId,
  pin: fakeIng.pin,
  accounts: [],
  depots: [fakeDepot],
};

const sends = (request: string, order: string) => new RegExp(`(?:^|')${order}:\\d+:\\d+`).test(request);
const isInit = (request: string) => sends(request, 'HKIDN') && !sends(request, 'HKSYN');
const isStatement = (request: string) => sends(request, 'HKKAZ') || sends(request, 'HKCAZ');

function updateLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

function replace(wire: string, search: string | RegExp, replacement: string): string {
  const edited = wire.replace(search, replacement);
  if (edited === wire) throw new Error('Fixture mutation did not change data');
  return edited;
}

function editFirstBinary(wire: string, change: (payload: string) => string): string {
  const prefix = /@(\d+)@/.exec(wire);
  if (!prefix) throw new Error('Fixture reply is missing its booked payload');
  const start = prefix.index + prefix[0].length;
  const end = start + Number(prefix[1]);
  const payload = change(wire.slice(start, end));
  return `${wire.slice(0, prefix.index)}@${payload.length}@${payload}${wire.slice(end)}`;
}

function edited(exchange: FinTSTransport, edit: Edit) {
  const state = { edits: 0 };
  const wrapped: FinTSTransport = async (url, request) => {
    const reply = await exchange(url, request);
    const changed = edit(reply, request);
    if (changed === reply) return reply;
    state.edits++;
    return updateLength(changed);
  };
  return { wrapped, state };
}

async function readAccount(scenario: IngScenario, format: Format, edit: Edit) {
  const bank = fakeIngBank(scenario, format);
  const { wrapped, state } = edited(bank.exchange, edit);
  const result = await createIngReader(fakeIng, wrapped, fakeNow)(fakeWindow);
  expect(state.edits).toBeGreaterThan(0);
  return { result, seen: bank.seen };
}

async function readDepot(edit: Edit) {
  const bank = fakeIngBank('depot');
  const { wrapped, state } = edited(bank.exchange, edit);
  const result = await createIngConnection(depotProfile, wrapped, fakeNow).readDepot(fakeDepot.depotKey);
  expect(state.edits).toBeGreaterThan(0);
  return result;
}

const withEmptyPeriod =
  (order: string, success: string): Edit =>
  (reply, request) =>
    sends(request, order) ? replace(reply, success, `${success}+${emptyPeriod}`) : reply;

const otherExchanges = [
  ['HKSAL', 'empty', withEmptyPeriod('HKSAL', '0020::Executed'), failed],
  ['HKSPA', 'sepa-refresh', withEmptyPeriod('HKSPA', '0020::Executed'), incomplete],
  [
    'init',
    'empty',
    (reply: string, request: string) => (isInit(request) ? replace(reply, '0020::Accepted', `0020::Accepted+${emptyPeriod}`) : reply),
    incomplete,
  ],
  ['HKEND', 'empty', withEmptyPeriod('HKEND', '0100::Ended'), failed],
] as const;

test.each(
  otherExchanges.flatMap(([name, scenario, edit, expected]) => formats.map((format) => [name, format, scenario, edit, expected] as const)),
)('3010 beside the success code on %s (%s) does not complete', async (_name, format, scenario, edit, expected) => {
  const { result } = await readAccount(scenario, format, edit);
  expectSafeDiagnostic(result).toEqual(expected);
});

test('3010 beside the success code on a depot read does not complete', async () => {
  expectSafeDiagnostic(await readDepot(withEmptyPeriod('HKWPD', '0020::Executed'))).toEqual(incomplete);
});

test.each(formats.flatMap((format) => (['empty-period', 'empty'] as const).map((scenario) => [scenario, format] as const)))(
  '3010 in the message feedback of statement scenario %s (%s) is refused',
  async (scenario, format) => {
    const { result, seen } = await readAccount(scenario, format, (reply, request) =>
      isStatement(request) ? replace(reply, '0010::Received', `0010::Received+${emptyPeriod}`) : reply,
    );
    expectSafeDiagnostic(result).toEqual(incomplete);
    expect(seen).not.toContain('HKSAL');
  },
);

const emptyFinalPage =
  (answer: string): Edit =>
  (reply, request) => {
    if (!isStatement(request) || !request.includes('PAGE?+2')) return reply;
    const page = editFirstBinary(reply, (payload) =>
      replace(replace(payload, /:61:[\s\S]*?(?=:62F:)/, ''), ':62F:C260131EUR75,32', ':62F:C260131EUR87,66'),
    );
    return answer === '0020::Executed' ? page : replace(page, '0020::Executed', answer);
  };

test('a page with a booking followed by a final empty 3010 page is refused', async () => {
  const { result, seen } = await readAccount('initial', 'mt940', emptyFinalPage(emptyPeriod));
  expectSafeDiagnostic(result).toEqual(incomplete);
  expect(seen).not.toContain('HKSAL');
});

test('the same pages with 0020 on the final empty page complete', async () => {
  const { result } = await readAccount('initial', 'mt940', emptyFinalPage('0020::Executed'));
  expect(result).toMatchObject({ kind: 'complete', bookings: [{ amountMinor: -1234n }] });
});
