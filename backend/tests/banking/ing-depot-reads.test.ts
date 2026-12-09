import { afterEach, beforeEach, expect, type Mock, spyOn, test } from 'bun:test';
import type { FinTSTransport, Segment } from 'lib-fints';
import { CustomerMessage, Message } from 'lib-fints';
import { mt535FrameSummary } from '../../src/banking/fints/failure-stage';
import {
  fakeDepot,
  fakeDepotStatement,
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakeWindow,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import { type DepotScenario, depotScenarios } from '../../src/banking/fints/fake-ing-depot';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import type { DiagnosticEvent } from '../../src/banking/fints/ing-reader';
import { parseMt535 } from '../../src/banking/fints/mt535-statement';
import { describeDiagnostic } from '../../src/live-check/diagnostic-trace';
import { changed, editedBank, editFirstBinary } from '../fixtures/ing-wire';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';
import { dialogsOf } from '../fixtures/sync-dialog';

const profile: IngLoginProfile = {
  productId: fakeIng.productId,
  userId: fakeIng.userId,
  pin: fakeIng.pin,
  accounts: [{ accountKey: fakeIng.accountKey, iban: fakeIng.iban }],
  depots: [fakeDepot],
};
const depotSecrets = [
  privateCanary,
  fakeIng.pin,
  fakeIng.userId,
  fakeDepot.depotNumber,
  'DE0005190003',
  'DE0001102580',
  '519000',
  'BAYERISCHE',
  'BUNDESREP',
];
const json = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? `${item}n` : item));
const consoleNames = ['log', 'info', 'warn', 'error', 'debug'] as const;
let consoleSpies: Mock<(...args: unknown[]) => void>[] = [];

beforeEach(() => {
  consoleSpies = consoleNames.map((name) => spyOn(console, name).mockImplementation(() => undefined));
});

afterEach(() => {
  for (const spy of consoleSpies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

function expectNoDepotSecrets(value: unknown) {
  const text = json(value);
  for (const secret of depotSecrets) expect(text).not.toContain(secret);
}

async function readDepot(scenario: DepotScenario, wrap?: (exchange: FinTSTransport) => FinTSTransport) {
  const bank = fakeIngBank(scenario);
  const events: DiagnosticEvent[] = [];
  const exchange = wrap ? wrap(bank.exchange) : bank.exchange;
  const connection = createIngConnection(profile, exchange, fakeNow, (event) => {
    events.push(event);
  });
  const result = await connection.readDepot(fakeDepot.depotKey);
  expectNoDepotSecrets(events);
  expect(json(result)).not.toContain(privateCanary);
  return { result, events, seen: bank.seen, connection };
}

const frameEvents = (events: readonly DiagnosticEvent[]) => events.filter((event) => event.kind === 'mt535Frame');

test('reads the depot digit for digit over one login as a frozen statement', async () => {
  const { result, seen, connection } = await readDepot('depot');
  expect(result).toEqual({ kind: 'complete', statement: fakeDepotStatement, session: connection.session() ?? '' });
  expect(dialogsOf(seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKWPD', 'HKEND'],
  ]);
  if (result.kind !== 'complete') return;
  const { statement } = result;
  expect(Object.keys(statement)).toEqual(['statementDate', 'holdings', 'total']);
  expect(Object.isFrozen(statement)).toBe(true);
  expect(Object.isFrozen(statement.holdings)).toBe(true);
  expect(Object.isFrozen(statement.total)).toBe(true);
  for (const holding of statement.holdings) {
    expect(Object.isFrozen(holding)).toBe(true);
    expect(Object.isFrozen(holding.price)).toBe(true);
    expect(Object.isFrozen(holding.value)).toBe(true);
  }
  expect(Object.isFrozen(statement.holdings[0]?.acquisitionPrice)).toBe(true);
});

test('reads a depot answer paged over two HKWPD exchanges', async () => {
  const marks: (string | undefined)[] = [];
  const recordMarks =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const order = Message.decode(wire).findSegment<Segment & { continuationMark?: string }>('HKWPD');
      if (order) marks.push(order.continuationMark);
      return exchange(url, wire);
    };
  const { result, seen, events, connection } = await readDepot('depot-pages', recordMarks);
  expect(result).toEqual({ kind: 'complete', statement: fakeDepotStatement, session: connection.session() ?? '' });
  expect(dialogsOf(seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKWPD', 'HKWPD:next', 'HKEND'],
  ]);
  expect(marks).toEqual([undefined, 'PAGE+2']);
  expect(frameEvents(events)).toEqual([]);
});

test('a repeated mark on the last depot page ends incomplete like statements', async () => {
  const { result, seen } = await readDepot('depot-repeated-mark');
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'statementSequenceBroken' });
  expect(seen.filter((request) => request.startsWith('HKWPD'))).toEqual(['HKWPD', 'HKWPD:next']);
});

test('a fresh mark on the last depot page is caught by the MT535 page order', async () => {
  const freshMark =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      if (wire.includes('PAGE?+3')) return exchange(url, wire.replace('PAGE?+3', 'PAGE?+2'));
      const reply = await exchange(url, wire);
      if (!wire.includes("'HKWPD:") || !wire.includes('PAGE?+2')) return reply;
      const marked = reply.replace('0020::Executed', '3040::More:PAGE?+3');
      return marked.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(marked.length).padStart(12, '0')}`);
    };
  const { result, seen, events } = await readDepot('depot-pages', freshMark);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'depotIncomplete' });
  expect(seen.filter((request) => request.startsWith('HKWPD'))).toEqual(['HKWPD', 'HKWPD:next', 'HKWPD:next']);
  expect(frameEvents(events)).toMatchObject([{ kind: 'mt535Frame', expected: 'page' }]);
});

test('reads an inactive depot as zero holdings without a total', async () => {
  const { result } = await readDepot('depot-empty');
  expect(result).toMatchObject({ kind: 'complete', statement: { statementDate: '2026-01-31', holdings: [] } });
  expect(result.kind === 'complete' && 'total' in result.statement).toBe(false);
});

test.each([
  ['depot-wrong-account', { kind: 'incomplete', reason: 'statementAccountMismatch' }],
  ['depot-total', { kind: 'incomplete', reason: 'depotIncomplete' }],
  ['depot-frame', { kind: 'incomplete', reason: 'depotInvalid' }],
] as const)('%s ends incomplete after HKWPD was sent', async (scenario, expected) => {
  const { result, seen, events } = await readDepot(scenario);
  expectSafeDiagnostic(result).toEqual(expected);
  expect(seen).toContain('HKWPD');
  expect(frameEvents(events)).toHaveLength(scenario === 'depot-frame' ? 1 : 0);
});

const statementEdits = [
  ['a statement date after today', ':98A::STAT//20260131', ':98A::STAT//20260202', 'depotInvalid'],
  ['a holding value in another currency', ':19A::HOLD//EUR4475,00', ':19A::HOLD//USD4475,00', 'depotInvalid'],
  ['a total in another currency', ':19A::HOLP//EUR14325,00', ':19A::HOLP//USD14325,00', 'depotInvalid'],
  ['a holding value beyond the cent', ':19A::HOLD//EUR4475,00', ':19A::HOLD//EUR4475,001', 'depotInvalid'],
  ['a total beyond the cent', ':19A::HOLP//EUR14325,00', ':19A::HOLP//EUR14325,001', 'depotInvalid'],
  ['a total one cent below the holding values', ':19A::HOLP//EUR14325,00', ':19A::HOLP//EUR14324,99', 'depotIncomplete'],
  ['a safekeeping account at another bank', ':97A::SAFE//50010517/', ':97A::SAFE//12030000/', 'statementAccountMismatch'],
] as const;

const editStatement = (search: string, replacement: string) => (reply: string, request: string) =>
  request.includes("'HKWPD:") ? editFirstBinary(reply, (payload) => changed(payload, search, replacement)) : reply;

test.each(statementEdits)('a depot statement with %s ends incomplete after HKWPD was sent', async (_name, search, replacement, reason) => {
  const edit = editStatement(search, replacement);
  const { result, seen } = await readDepot('depot', (exchange) => async (url, wire) => edit(await exchange(url, wire), wire));
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason });
  expect(seen).toContain('HKWPD');
});

test('accepts a depot statement dated today', async () => {
  const { exchange, state } = editedBank('depot', editStatement(':98A::STAT//20260131', ':98A::STAT//20260201'));
  const result = await createIngConnection(profile, exchange, fakeNow).readDepot(fakeDepot.depotKey);
  expect(state.edits).toBe(1);
  expect(result).toMatchObject({ kind: 'complete', statement: { ...fakeDepotStatement, statementDate: '2026-02-01' } });
});

test('locates a broken depot frame with labels and line numbers only', async () => {
  const { events } = await readDepot('depot-frame');
  const [frame] = frameEvents(events);
  expect(frame).toEqual({ kind: 'mt535Frame', line: 39, lines: 38, expected: 'end', found: 'none', previous: ':16S:', endings: 'crlf' });
  expect(Object.isFrozen(frame)).toBe(true);
  if (!frame) return;
  expect(describeDiagnostic(frame)).toBe('mt535 line=39 of=38 expected=end kind=none previous=:16S: endings=crlf');
});

test.each([
  ['depot-tan', { kind: 'actionRequired', reason: 'approvalRequired' }],
  ['depot-no-order', { kind: 'failed', authRejected: false, reason: 'ordersUnavailable' }],
  ['depot-unsupported', { kind: 'failed', authRejected: false, reason: 'accountNotSupported' }],
] as const)('%s is refused before HKWPD is sent', async (scenario, expected) => {
  const { result, seen } = await readDepot(scenario);
  expectSafeDiagnostic(result).toEqual(expected);
  expect(seen.some((request) => request.startsWith('HKWPD'))).toBe(false);
  expect(seen).toContain('HKSYN');
});

test('refuses an unknown depot key without a request', async () => {
  const bank = fakeIngBank('depot');
  const connection = createIngConnection(profile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readDepot(fakeIng.accountKey)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'invalidWindow',
  });
  expectSafeDiagnostic(await connection.readDepot('unconfigured-fixture')).toEqual({
    kind: 'failed',
    authRejected: false,
    reason: 'invalidWindow',
  });
  expect(bank.seen).toEqual([]);
});

test('a depot read and an account read share one login', async () => {
  const bank = fakeIngBank('depot');
  const connection = createIngConnection(profile, bank.exchange, fakeNow);
  const depot = await connection.readDepot(fakeDepot.depotKey);
  const session = connection.session();
  const account = await connection.readAccount(fakeIng.accountKey, fakeWindow, session);
  expect(depot).toMatchObject({ kind: 'complete', session });
  expect(account).toMatchObject({ kind: 'complete', session });
  expect(bank.seen.filter((request) => request === 'HKSYN')).toEqual(['HKSYN']);
  expect(await connection.readDepot(fakeDepot.depotKey, session)).toEqual(depot);
});

test('a login rejection during a depot read halts later reads without a request', async () => {
  const rejectDepot =
    (exchange: FinTSTransport): FinTSTransport =>
    async (url, wire) => {
      const reply = await exchange(url, wire);
      return wire.includes("'HKWPD:") ? reply.replace(/(HIRMS:3:2:\d+\+)0020::Executed/, '$19942::Rejected') : reply;
    };
  const { result, seen, connection } = await readDepot('depot', rejectDepot);
  const refused = { kind: 'failed', authRejected: true, reason: 'loginRejected' } as const;
  expectSafeDiagnostic(result).toEqual(refused);
  const requests = seen.length;
  expect(await connection.readDepot(fakeDepot.depotKey)).toEqual(refused);
  expect(await connection.readAccount(fakeIng.accountKey, fakeWindow)).toEqual(refused);
  expect(seen.length).toBe(requests);
});

test('refuses an invalid depot profile without a request', async () => {
  const bank = fakeIngBank('depot');
  for (const depots of [
    [fakeDepot, fakeDepot],
    [fakeDepot, { depotKey: 'other-depot', depotNumber: '45' }],
    [{ depotKey: fakeIng.accountKey, depotNumber: '46' }],
    [{ depotKey: ' ', depotNumber: '46' }],
    [{ depotKey: 'other-depot', depotNumber: '12345678901' }],
    [{ depotKey: 'other-depot', depotNumber: '4a' }],
    Array.from({ length: 11 }, (_, index) => ({ depotKey: `depot-${index}`, depotNumber: String(index + 1) })),
  ]) {
    const connection = createIngConnection({ ...profile, depots }, bank.exchange, fakeNow);
    expectSafeDiagnostic(await connection.readDepot(fakeDepot.depotKey)).toEqual({
      kind: 'failed',
      authRejected: false,
      reason: 'invalidProfile',
    });
  }
  expect(bank.seen).toEqual([]);
});

test('keeps every depot scenario out of failure details and events', async () => {
  for (const scenario of depotScenarios) {
    const { result, events } = await readDepot(scenario);
    if (result.kind !== 'complete') expectSafeDiagnostic(result);
    for (const event of events) expectNoDepotSecrets(describeDiagnostic(event));
  }
});

test('prints an empty MT535 payload as line zero of zero', () => {
  const parsed = parseMt535('');
  if (parsed.kind !== 'rejected') throw new Error('empty payload parsed');
  expect(describeDiagnostic(mt535FrameSummary(parsed.position))).toBe(
    'mt535 line=0 of=0 expected=end kind=none previous=none endings=none',
  );
});

test('prints every MT535 position field it cannot re-validate as unknown', () => {
  const forged = {
    line: -1,
    lines: 100001,
    expected: privateCanary,
    found: `:${privateCanary}:`,
    previous: 7,
    get endings(): string {
      throw new Error(privateCanary);
    },
  };
  const line = describeDiagnostic(mt535FrameSummary(forged));
  expect(line).toBe('mt535 line=unknown of=unknown expected=unknown kind=unknown previous=unknown endings=unknown');
  expect(describeDiagnostic(mt535FrameSummary(undefined))).toBe(line);
  expect(
    describeDiagnostic(mt535FrameSummary({ line: 1.5, lines: '3', expected: 'frame', found: 'line', previous: ':1:', endings: 'CRLF' })),
  ).toBe(line);
});

type WireEdit = (order: string) => string;
const lengthFixed = (wire: string) => wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
const firstPage =
  (edit: WireEdit): WireEdit =>
  (order) =>
    order.includes('PAGE') ? order : edit(order);

async function readWithSentOrder(scenario: DepotScenario, edit: WireEdit) {
  const encode = CustomerMessage.prototype.encode;
  const spy = spyOn(CustomerMessage.prototype, 'encode').mockImplementation(function (this: CustomerMessage) {
    const wire = encode.call(this);
    const edited = wire.replace(/'HKWPD:\d+:6\+[^']*'/, (order) => edit(order));
    return edited === wire ? wire : lengthFixed(edited);
  });
  try {
    return await readDepot(scenario);
  } finally {
    spy.mockRestore();
  }
}

const orderEdits: readonly (readonly [string, DepotScenario, WireEdit, readonly string[]])[] = [
  ['a wrong depot number', 'depot', firstPage((order) => order.replace('0000000045', '0000000046')), []],
  ['a sub-account', 'depot', firstPage((order) => order.replace('0000000045::', '0000000045:1:')), []],
  ['a currency', 'depot', firstPage((order) => order.replace(/'$/, "+EUR'")), []],
  ['a price quality', 'depot', firstPage((order) => order.replace(/'$/, "++1'")), []],
  ['a maximum number of entries', 'depot', firstPage((order) => order.replace(/'$/, "+++5'")), []],
  ['a wrong continuation mark on page 2', 'depot-pages', (order) => order.replace('PAGE?+2', 'PAGE?+9'), ['HKWPD']],
];

test.each(orderEdits)('an HKWPD with %s is stopped before it is sent', async (_name, scenario, edit, sent) => {
  let edited = 0;
  const { result, seen } = await readWithSentOrder(scenario, (order) => {
    const changed = edit(order);
    if (changed !== order) edited++;
    return changed;
  });
  expect(edited).toBe(1);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(seen.filter((request) => request.startsWith('HKWPD'))).toEqual([...sent]);
  expect(seen.at(-1)).toBe(sent.length === 0 ? 'HKIDN' : 'HKWPD');
});

test('reads the depot when lib-fints queues HKSPA inside the depot dialog', async () => {
  const { result, seen, connection } = await readDepot('depot-sepa');
  expect(result).toEqual({ kind: 'complete', statement: fakeDepotStatement, session: connection.session() ?? '' });
  const dialogs = [
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKSPA', 'HKWPD', 'HKEND'],
  ];
  expect(dialogsOf(seen)).toEqual(dialogs);
  const unlistedBank = fakeIngBank('depot-sepa');
  const unlisted = createIngConnection({ ...profile, accounts: [fakeExtraAccounts.discovered] }, unlistedBank.exchange, fakeNow);
  expect(await unlisted.readDepot(fakeDepot.depotKey)).toMatchObject({ kind: 'complete', statement: fakeDepotStatement });
  expect(dialogsOf(unlistedBank.seen)).toEqual(dialogs);
});

test('a failed depot read leaves no state for the next account read', async () => {
  const bank = fakeIngBank('depot-frame');
  const connection = createIngConnection(profile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readDepot(fakeDepot.depotKey)).toEqual({ kind: 'incomplete', reason: 'depotInvalid' });
  const session = connection.session();
  expect(await connection.readAccount(fakeIng.accountKey, fakeWindow, session)).toMatchObject({ kind: 'complete', session });
  expect(dialogsOf(bank.seen)).toEqual([
    ['HKSYN', 'HKEND'],
    ['HKIDN', 'HKWPD', 'HKEND'],
    ['HKIDN', 'HKKAZ', 'HKKAZ:next', 'HKEND'],
    ['HKIDN', 'HKSAL', 'HKEND'],
  ]);
});

const emptyProfile: IngLoginProfile = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin, accounts: [], depots: [] };
const giroEntry = { entryKind: 'account', iban: fakeIng.iban, depotNumber: null, currency: 'EUR', bankKind: 'checking', supported: true };
const otherEntry = { ...giroEntry, iban: 'DE43500105170000000041' };

test('the depot scenario lists the depot by its number as supported', async () => {
  const bank = fakeIngBank('depot');
  const connection = createIngConnection(emptyProfile, bank.exchange, fakeNow);
  const result = await connection.listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts).toMatchObject([
    otherEntry,
    giroEntry,
    { entryKind: 'depot', iban: null, depotNumber: fakeDepot.depotNumber, currency: 'EUR', bankKind: 'depot', supported: true },
  ]);
  expect(result.accounts.map((listed) => listed.labels.configured)).toEqual([undefined, undefined, undefined]);
  expect(result.accounts[2]?.labels).toMatchObject({ depot: true, supported: false });
  expect(JSON.stringify(result.accounts)).not.toContain(privateCanary);
  expect(bank.seen).not.toContain('HKWPD');
});

test('a depot entry without the depot order is an unsupported account without IBAN', async () => {
  const result = await createIngConnection(emptyProfile, fakeIngBank('depot-unsupported').exchange, fakeNow).listAccounts();
  expect(result.kind).toBe('listed');
  if (result.kind !== 'listed') return;
  expect(result.accounts[2]).toMatchObject({
    entryKind: 'account',
    iban: null,
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'depot',
    supported: false,
  });
});

test.each(['depot-tan', 'depot-no-order'] as const)(
  '%s: lists the depot as unsupported because its read would not be sent',
  async (scenario) => {
    const bank = fakeIngBank(scenario);
    const result = await createIngConnection(emptyProfile, bank.exchange, fakeNow).listAccounts();
    expect(result.kind).toBe('listed');
    if (result.kind !== 'listed') return;
    expect(result.accounts[2]).toMatchObject({
      entryKind: 'depot',
      depotNumber: fakeDepot.depotNumber,
      bankKind: 'depot',
      supported: false,
    });
    expect(bank.seen).not.toContain('HKWPD');
  },
);
