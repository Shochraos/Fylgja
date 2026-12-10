import { expect, spyOn, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { FinTSClient, Message, Mt535Parser } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import {
  fakeDepot,
  fakeExtraAccounts,
  fakeIng,
  fakeIngBank,
  fakeNow,
  fakePending,
  fakeWindow,
  lastDayWindow,
  privateCanary,
} from '../../src/banking/fints/fake-ing-bank';
import { createIngConnection, type IngLoginProfile } from '../../src/banking/fints/ing-connection';
import { createIngReader } from '../../src/banking/fints/ing-reader';
import { createIngTransport } from '../../src/banking/fints/ing-transport';
import type { ReadResult } from '../../src/banking/fints/types';
import { syncWindow } from '../../src/banking/sync-window';
import { changed, editedBank, editFirstBinary, type Format, formats, type ReplyEdit } from '../fixtures/ing-wire';
import { expectSafeDiagnostic } from '../fixtures/reason-privacy';

const giro = { accountKey: fakeIng.accountKey, iban: fakeIng.iban };
const login = { productId: fakeIng.productId, userId: fakeIng.userId, pin: fakeIng.pin };
const severalProfile: IngLoginProfile = { ...login, accounts: [giro, fakeExtraAccounts.listed, fakeExtraAccounts.discovered] };
const windowFor = (accountKey: string) => ({ ...fakeWindow, accountKey });
const bookedBalance = { kind: 'booked', amountMinor: 8000n, currency: 'EUR', observedAt: '2026-02-01T12:34:56.000Z' } as const;

function amountsOf(result: ReadResult | undefined) {
  expect(result?.kind).toBe('complete');
  if (result?.kind !== 'complete') return [];
  return [...result.bookings.map((booking) => booking.amountMinor), result.balance.amountMinor];
}

test.each(formats)(
  '%s: reads all booked pages, the pending entry, the closing balance on the window end and the independently returned balance',
  async (format) => {
    const bank = fakeIngBank('initial', format);
    const read = createIngReader(fakeIng, bank.exchange, fakeNow);
    expect(bank.seen).toEqual([]);
    const result = await read(fakeWindow);
    expect(result.kind).toBe('complete');
    if (result.kind !== 'complete') return;
    expect(
      result.bookings.map(({ bookingDate, valueDate, amountMinor, currency, entryStatus }) => [
        bookingDate,
        valueDate,
        amountMinor,
        currency,
        entryStatus,
      ]),
    ).toEqual([
      ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
      ['2026-01-06', '2026-01-07', -1234n, 'EUR', 'booked'],
    ]);
    expect(result.balance).toEqual(bookedBalance);
    expect(result.closingBalance).toEqual({ day: fakeWindow.to, amountMinor: 7532n, currency: 'EUR' });
    expect(result.pending).toEqual([{ ...fakePending }]);
    expect(bank.synchronizedIds).toEqual(['0']);
    expect(bank.seen.filter((order) => /HKKAZ|HKCAZ|HKSAL/.test(order))).toEqual(
      format === 'mt940' ? ['HKKAZ', 'HKKAZ:next', 'HKSAL'] : ['HKCAZ', 'HKCAZ:next', 'HKSAL'],
    );
    for (const privateValue of [fakeIng.pin, fakeIng.userId, fakeIng.iban, privateCanary]) {
      expect(result.session).not.toContain(privateValue);
    }
  },
);

test.each(formats)('%s: an answer without a pending part has no pending entries', async (format) => {
  const result = await createIngReader(fakeIng, fakeIngBank('no-pending', format).exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', pending: [] });
});

test.each(formats)('%s: reads the pending entry of each account over one login', async (format) => {
  const connection = createIngConnection(severalProfile, fakeIngBank('several-accounts', format).exchange, fakeNow);
  const results: ReadResult[] = [];
  for (const { accountKey } of severalProfile.accounts) {
    const result = await connection.readAccount(accountKey, windowFor(accountKey));
    expect(result).toMatchObject({ kind: 'complete', pending: [{ ...fakePending }] });
    results.push(result);
  }
  expect(results.map(amountsOf)).toEqual([
    [-1234n, -1234n, 8000n],
    [-500n, -500n, 4300n],
    [-750n, -750n, 4400n],
  ]);
});

test.each([
  ['mt940', 'pending-wrong-account', 'statementAccountMismatch'],
  ['camt', 'pending-wrong-account', 'statementAccountMismatch'],
  ['mt940', 'pending-floor', 'pendingIncomplete'],
  ['mt940', 'pending-sum', 'pendingIncomplete'],
  ['camt', 'pending-sum', 'unexpectedError'],
  ['mt940', 'pending-frame', 'unexpectedError'],
  ['camt', 'pending-frame', 'unexpectedError'],
  ['mt940', 'pending-bad-date', 'unexpectedError'],
  ['camt', 'pending-bad-date', 'unexpectedError'],
] as const)('%s: a read with %s is incomplete with %s', async (format, scenario, reason) => {
  const bank = fakeIngBank(scenario, format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason });
  expect(bank.seen).not.toContain('HKSAL');
});

test.each(formats)('%s: an empty pending element counts as no pending part', async (format) => {
  const segment = format === 'mt940' ? 'HIKAZ' : 'HICAZ';
  const { exchange, state } = editedBank(
    'no-pending',
    (reply, request) => {
      const end = reply.lastIndexOf("'HNHBS:");
      if (!request.includes('PAGE?+2') || !reply.includes(`'${segment}:`) || end < 0) return reply;
      return `${reply.slice(0, end)}+@0@${reply.slice(end)}`;
    },
    format,
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(state.edits).toBe(1);
  expect(result).toMatchObject({ kind: 'complete', pending: [] });
});

async function readWithNoted(format: Format, change: (noted: unknown) => unknown) {
  const original = FinTSClient.prototype.getAccountStatements;
  const spy = spyOn(FinTSClient.prototype, 'getAccountStatements').mockImplementation(async function (
    this: FinTSClient,
    ...args: Parameters<FinTSClient['getAccountStatements']>
  ) {
    const response = await original.apply(this, args);
    return { ...response, notedStatements: change(response.notedStatements) } as typeof response;
  });
  try {
    return await createIngReader(fakeIng, fakeIngBank('initial', format).exchange, fakeNow)(fakeWindow);
  } finally {
    spy.mockRestore();
  }
}

test.each([
  ['mt940', 'missing', () => undefined, 'replyMalformed'],
  ['camt', 'missing', () => undefined, 'replyMalformed'],
  ['mt940', 'fewer than the pending parts', () => [], 'pendingInvalid'],
  ['camt', 'fewer than the pending parts', () => [], 'pendingInvalid'],
  ['mt940', 'not records', (noted: unknown) => (Array.isArray(noted) ? noted.map(() => privateCanary) : noted), 'replyMalformed'],
] as const)('%s: pending statements that are %s end incomplete', async (format, _name, change, reason) => {
  expectSafeDiagnostic(await readWithNoted(format, change)).toEqual({ kind: 'incomplete', reason });
});

const sendsOrder = (request: string, order: string) => new RegExp(`(?:^|')${order}:\\d+:\\d+`).test(request);

test('camt: a part that declares UTF-8 in its XML prolog is read as UTF-8', async () => {
  const utf8AsLatin1 = Buffer.from('Fixture Bücher', 'utf8').toString('latin1');
  const { exchange, state } = editedBank(
    'initial',
    (reply, request) =>
      sendsOrder(request, 'HKCAZ')
        ? editFirstBinary(reply, (part) => `<?xml version="1.0" encoding="UTF-8"?>${part.replace('Fixture shop', utf8AsLatin1)}`)
        : reply,
    'camt',
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(state.edits).toBeGreaterThan(0);
  expect(result.kind === 'complete' ? result.bookings.map((booking) => booking.description) : result).toContain('Fixture Bücher');
});

test('camt: a part of repeated unterminated XML prologs ends incomplete without superlinear work', async () => {
  const hostile = '<?xml encoding="UTF-8"'.repeat(1_200);
  const { exchange, state } = editedBank(
    'initial',
    (reply, request) => (sendsOrder(request, 'HKCAZ') && state.edits === 0 ? editFirstBinary(reply, () => hostile) : reply),
    'camt',
  );
  const started = performance.now();
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  const elapsed = performance.now() - started;
  expect(state.edits).toBe(1);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(elapsed).toBeLessThan(2_000);
});

const withExtraSegments = (reply: string, segments: readonly string[]) => {
  const trailer = reply.lastIndexOf("'HNHBS:");
  if (trailer < 0) throw new Error('no trailer');
  return `${reply.slice(0, trailer)}'${segments.join("'")}${reply.slice(trailer)}`;
};

const segmentsOf = (reply: string, id?: string) =>
  Message.decode(reply).segments.filter((segment) => id === undefined || segment.header.segId === id).length;
const filledTo = (reply: string, total: number, segment: (index: number) => string, id?: string) =>
  withExtraSegments(
    reply,
    Array.from({ length: total - segmentsOf(reply, id) }, (_, index) => segment(index)),
  );
const unknownSegment = () => 'XQ:99:1+x';
const accountEntry = (index: number) => {
  const number = String(1_000_000 + index).padStart(10, '0');
  return `HIUPD:99:6+${number}::280:50010517+DE0050010517${number}+${fakeIng.userId}+1+EUR+H++++HKKAZ:1+HKSAL:1`;
};
const tanMethods = () =>
  `HITANS:99:7+1+1+0+J:N:0:${['100', '2', 'M', 'HHD', '1', 'T', '6', '1', 'C', '9', 'N', '0', 'N', '0', '0', 'N', 'N', '00', '0', 'N', '0', '1', '1', '1', 'N', 'N'].join(':')}`;
const refusedLogin = { kind: 'failed', authRejected: true, reason: 'loginReplyUnreadable' } as const;

test.each([
  ['1000 segments in a statement answer', 'HKKAZ', 1000, unknownSegment, undefined, 'complete'],
  ['1001 segments in a statement answer', 'HKKAZ', 1001, unknownSegment, undefined, { kind: 'incomplete', reason: 'replyMalformed' }],
  ['1001 segments in the login answer', 'HKSYN', 1001, unknownSegment, undefined, refusedLogin],
  ['200 account entries in the login answer', 'HKSYN', 200, accountEntry, 'HIUPD', 'complete'],
  ['201 account entries in the login answer', 'HKSYN', 201, accountEntry, 'HIUPD', refusedLogin],
  ['16 TAN method segments in the login answer', 'HKSYN', 16, tanMethods, 'HITANS', 'complete'],
  ['17 TAN method segments in the login answer', 'HKSYN', 17, tanMethods, 'HITANS', refusedLogin],
] as const)('a bank answer is bounded in shape before the library works on it: %s', async (_name, order, total, segment, id, expected) => {
  const { exchange, state } = editedBank('initial', (reply, request) =>
    sendsOrder(request, order) && state.edits === 0 ? filledTo(reply, total, segment, id) : reply,
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(state.edits).toBe(1);
  if (expected === 'complete') expect(result.kind).toBe('complete');
  else expectSafeDiagnostic(result).toEqual(expected);
});

test('mt940: a reply with forty segments of ten thousand repeated empty values is decoded without quadratic work', async () => {
  const repeated = `HIKKU:9:1+CARD${'+'.repeat(10_004)}`;
  const { exchange, state } = editedBank('initial', (reply, request) =>
    sendsOrder(request, 'HKKAZ') && state.edits === 0 ? withExtraSegments(reply, Array<string>(40).fill(repeated)) : reply,
  );
  const started = performance.now();
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  const elapsed = performance.now() - started;
  expect(state.edits).toBe(1);
  expect(result.kind).toBe('complete');
  expect(elapsed).toBeLessThan(2_000);
});

test('bank parameters that list one transaction nine hundred times are not written out once per entry on every answer', async () => {
  const { exchange, state } = editedBank('initial', (reply, request) => {
    if (!sendsOrder(request, 'HKSYN')) return reply;
    const listed = changed(reply, /(HIPINS:5:1\+1\+1\+0\+4:30:8:::[^']*)/, `$1${':HKEKA:N'.repeat(900)}`);
    return withExtraSegments(listed, [`HIEKAS:99:5+1+1+0+J:N:N:${'F'.repeat(20_000)}`]);
  });
  const stringify = JSON.stringify;
  let longest = 0;
  JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
    const text: unknown = stringify.apply(JSON, args);
    if (typeof text === 'string') longest = Math.max(longest, text.length);
    return text;
  }) as typeof JSON.stringify;
  try {
    const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
    expect(result.kind).toBe('complete');
  } finally {
    JSON.stringify = stringify;
  }
  expect(state.edits).toBe(1);
  expect(longest).toBeGreaterThan(20_000);
  expect(longest).toBeLessThan(200_000);
});

test('a depot read leaves the MT535 payload to the reader and never runs the library parser on it', async () => {
  const profile: IngLoginProfile = { ...login, accounts: [], depots: [fakeDepot] };
  const hostile = `\r\n:16R:FIN\r\n:35B:ISIN DE0005190003\r\n:70E::HOLD//1${'+'.repeat(320)}\r\n:16S:FIN\r\n`;
  const untouched = editedBank('depot', (reply) => reply);
  const edited = editedBank('depot', (reply, request) => (sendsOrder(request, 'HKWPD') ? editFirstBinary(reply, () => hostile) : reply));
  const libraryParse = spyOn(Mt535Parser.prototype, 'parse');
  try {
    const complete = await createIngConnection(profile, untouched.exchange, fakeNow).readDepot(fakeDepot.depotKey);
    const refused = await createIngConnection(profile, edited.exchange, fakeNow).readDepot(fakeDepot.depotKey);
    expect(complete.kind).toBe('complete');
    expect(edited.state.edits).toBe(1);
    expectSafeDiagnostic(refused).toEqual({ kind: 'incomplete', reason: 'depotInvalid' });
    expect(libraryParse).toHaveBeenCalledTimes(0);
  } finally {
    libraryParse.mockRestore();
  }
});

test.each([
  ['booking text', 'Fixture shop', 'Fixture\u0000shop'],
  ['bank reference', 'NMSCNONREF', 'NMSCNONREF//BANK\u0000REF'],
] as const)('mt940: a %s with a NUL character ends incomplete as bookingInvalid', async (_name, search, replacement) => {
  const { exchange, state } = editedBank('initial', (reply, request) =>
    sendsOrder(request, 'HKKAZ') ? editFirstBinary(reply, (part) => changed(part, search, replacement)) : reply,
  );
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(state.edits).toBeGreaterThan(0);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'bookingInvalid' });
});

test('camt: a floor in the MT942 part does not touch the camt pending part', async () => {
  const result = await createIngReader(fakeIng, fakeIngBank('pending-floor', 'camt').exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({ kind: 'complete', pending: [{ ...fakePending }] });
});

test.each(formats)('%s: a confirmed empty period completes with the closing balance on the window end', async (format) => {
  const bank = fakeIngBank('empty-period', format);
  const result = await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow);
  expect(result).toMatchObject({
    kind: 'complete',
    bookings: [],
    pending: [fakePending],
    closingBalance: { day: fakeWindow.to, amountMinor: 10000n, currency: 'EUR' },
  });
  expect(bank.seen).toContain('HKSAL');
});

const incompleteAnswer = { kind: 'incomplete', reason: 'unexpectedBankAnswer' } as const;
const failedAnswer = { kind: 'failed', authRejected: false, reason: 'unexpectedBankAnswer' } as const;
const emptyPeriodRefusals = [
  ['empty-period-booking', incompleteAnswer],
  ['empty-period-continued', incompleteAnswer],
  ['unclear-empty', incompleteAnswer],
  ['empty-period-balance', failedAnswer],
] as const;

test.each(emptyPeriodRefusals.flatMap(([scenario, expected]) => formats.map((format) => [scenario, format, expected] as const)))(
  '%s (%s) does not complete',
  async (scenario, format, expected) => {
    const bank = fakeIngBank(scenario, format);
    expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual(expected);
    expect(bank.seen.includes('HKSAL')).toBe(scenario === 'empty-period-balance');
  },
);

const emptyPeriod = '3010::No entries';
const sends = (request: string, order: string) => new RegExp(`(?:^|')${order}:\\d+:\\d+`).test(request);
const isInit = (request: string) => sends(request, 'HKIDN') && !sends(request, 'HKSYN');
const isStatement = (request: string) => sends(request, 'HKKAZ') || sends(request, 'HKCAZ');
const withEmptyPeriod =
  (order: string, success: string): ReplyEdit =>
  (reply, request) =>
    sends(request, order) ? changed(reply, success, `${success}+${emptyPeriod}`) : reply;

async function readEdited(scenario: IngScenario, format: Format, edit: ReplyEdit) {
  const { bank, exchange, state } = editedBank(scenario, edit, format);
  const result = await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow);
  expect(state.edits).toBeGreaterThan(0);
  return { result, seen: bank.seen };
}

test.each(formats)('%s: an empty statement answered without 0020 or 3010 is not a confirmed empty period', async (format) => {
  const { result, seen } = await readEdited('empty', format, (reply, request) =>
    isStatement(request) ? changed(reply, '0020::Executed', '3060::Partly executed') : reply,
  );
  expectSafeDiagnostic(result).toEqual(incompleteAnswer);
  expect(seen).not.toContain('HKSAL');
});

const otherExchanges = [
  ['HKSAL', 'empty', withEmptyPeriod('HKSAL', '0020::Executed'), failedAnswer],
  ['HKSPA', 'sepa-refresh', withEmptyPeriod('HKSPA', '0020::Executed'), incompleteAnswer],
  [
    'init',
    'empty',
    (reply: string, request: string) => (isInit(request) ? changed(reply, '0020::Accepted', `0020::Accepted+${emptyPeriod}`) : reply),
    incompleteAnswer,
  ],
  ['HKEND', 'empty', withEmptyPeriod('HKEND', '0100::Ended'), failedAnswer],
] as const;

test.each(
  otherExchanges.flatMap(([name, scenario, edit, expected]) => formats.map((format) => [name, format, scenario, edit, expected] as const)),
)('3010 beside the success code on %s (%s) does not complete', async (_name, format, scenario, edit, expected) => {
  const { result } = await readEdited(scenario, format, edit);
  expectSafeDiagnostic(result).toEqual(expected);
});

test('3010 beside the success code on a depot read does not complete', async () => {
  const { exchange, state } = editedBank('depot', withEmptyPeriod('HKWPD', '0020::Executed'));
  const profile: IngLoginProfile = { ...login, accounts: [], depots: [fakeDepot] };
  const result = await createIngConnection(profile, exchange, fakeNow).readDepot(fakeDepot.depotKey);
  expect(state.edits).toBeGreaterThan(0);
  expectSafeDiagnostic(result).toEqual(incompleteAnswer);
});

test.each(formats.flatMap((format) => (['empty-period', 'empty'] as const).map((scenario) => [scenario, format] as const)))(
  '3010 in the message feedback of statement scenario %s (%s) is refused',
  async (scenario, format) => {
    const { result, seen } = await readEdited(scenario, format, (reply, request) =>
      isStatement(request) ? changed(reply, '0010::Received', `0010::Received+${emptyPeriod}`) : reply,
    );
    expectSafeDiagnostic(result).toEqual(incompleteAnswer);
    expect(seen).not.toContain('HKSAL');
  },
);

const emptyFinalPage =
  (answer: string): ReplyEdit =>
  (reply, request) => {
    if (!isStatement(request) || !request.includes('PAGE?+2')) return reply;
    const page = editFirstBinary(reply, (payload) =>
      changed(changed(payload, /:61:[\s\S]*?(?=:62F:)/, ''), ':62F:C260131EUR75,32', ':62F:C260131EUR87,66'),
    );
    return answer === '0020::Executed' ? page : changed(page, '0020::Executed', answer);
  };

test('a page with a booking followed by a final empty 3010 page is refused, and the same pages with 0020 complete', async () => {
  const refused = await readEdited('initial', 'mt940', emptyFinalPage(emptyPeriod));
  expectSafeDiagnostic(refused.result).toEqual(incompleteAnswer);
  expect(refused.seen).not.toContain('HKSAL');
  const { result } = await readEdited('initial', 'mt940', emptyFinalPage('0020::Executed'));
  expect(result).toMatchObject({ kind: 'complete', bookings: [{ amountMinor: -1234n }] });
});

test.each([
  ['missing', 'statementSequenceBroken'],
  ['repeated-mark', 'statementSequenceBroken'],
  ['uncorrelated', 'replyUncorrelated'],
  ['unclear-empty', 'unexpectedBankAnswer'],
  ['bad-amount', 'statementUnbalanced'],
  ['bad-booking-date', 'bookingInvalid'],
  ['wrong-account', 'statementAccountMismatch'],
] as const)('does not return a batch after %s', async (scenario, reason) => {
  const bank = fakeIngBank(scenario);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'incomplete', reason });
  expect(bank.seen).not.toContain('HKSAL');
});

test.each(formats)('%s: refuses a reconciled statement that does not cover the requested end date', async (format) => {
  const bank = fakeIngBank('early-close', format);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'incomplete',
    reason: 'statementEndNotCovered',
  });
  expect(bank.seen).not.toContain('HKSAL');
});

test.each(formats)('%s: interruption throws on the continuation exchange, not the first page', async (format) => {
  const bank = fakeIngBank('interrupted', format);
  let interrupted = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      try {
        return await bank.exchange(url, request);
      } catch (error) {
        interrupted = request.includes('PAGE?+2');
        throw error;
      }
    },
    fakeNow,
  )(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'transportFailed' });
  expect(interrupted).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test.each(formats)('%s: a malformed continuation returns a payload but no complete batch', async (format) => {
  const bank = fakeIngBank('malformed', format);
  let payloadReturned = false;
  const result = await createIngReader(
    fakeIng,
    async (url, request) => {
      const response = await bank.exchange(url, request);
      if (request.includes('PAGE?+2')) payloadReturned = /'HI(?:KAZ|CAZ):/.test(response);
      return response;
    },
    fakeNow,
  )(fakeWindow);
  expectSafeDiagnostic(result).toEqual({ kind: 'incomplete', reason: 'unexpectedError' });
  expect(payloadReturned).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test.each([
  ['wrong-balance', 'balanceInvalid'],
  ['stale-balance', 'balanceBeforeWindowEnd'],
  ['unclosed', 'unexpectedBankAnswer'],
] as const)('does not complete a read after %s', async (scenario, reason) => {
  const bank = fakeIngBank(scenario);
  expectSafeDiagnostic(await createIngReader(fakeIng, bank.exchange, fakeNow)(fakeWindow)).toEqual({
    kind: 'failed',
    authRejected: false,
    reason,
  });
});

test.each([
  ['invalid booked observation date', 'replyMalformed', 'C:80,00:EUR:20260201', 'C:80,00:EUR:20260132'],
  ['mismatched booked balance currency', 'balanceInvalid', 'C:80,00:EUR:', 'C:80,00:CAD:'],
  ['malformed booked amount', 'replyMalformed', 'C:80,00:EUR:', 'C:80,00x:EUR:'],
] as const)('does not substitute a noted balance when the booked balance is invalid: %s', async (_name, reason, search, replacement) => {
  const { exchange, state } = editedBank('empty', (response) =>
    response.includes("'HISAL:") ? changed(response, search, replacement) : response,
  );
  expect(await createIngReader(fakeIng, exchange, fakeNow)(fakeWindow)).toEqual({ kind: 'failed', authRejected: false, reason });
  expect(state.edits).toBe(1);
});

test('checks a balance reply against the account being read, not the giro', async () => {
  const bank = fakeIngBank('several-accounts');
  const exchange: FinTSTransport = async (url, wire) => {
    const reply = await bank.exchange(url, wire);
    if (!wire.includes("'HKSAL:") || !wire.includes('0000000043::280:')) return reply;
    return reply.replace(/HISAL:4:6:(\d+)\+0000000043::280:/, 'HISAL:4:6:$1+0000000042::280:');
  };
  const connection = createIngConnection(severalProfile, exchange, fakeNow);
  const results: ReadResult[] = [];
  for (const { accountKey } of severalProfile.accounts) results.push(await connection.readAccount(accountKey, windowFor(accountKey)));
  const [giroResult, savings, discovered] = results;
  expect(amountsOf(giroResult)).toEqual([-1234n, -1234n, 8000n]);
  expectSafeDiagnostic(savings ?? { kind: 'complete' }).toEqual({ kind: 'failed', authRejected: false, reason: 'balanceInvalid' });
  expect(amountsOf(discovered)).toEqual([-750n, -750n, 4400n]);
});

const today = accountDay(fakeNow());
const throwingWindow = {
  ...fakeWindow,
  get to(): string {
    throw new Error(privateCanary);
  },
};

test.each([
  ['an account key outside the profile', 'unconfigured-fixture', windowFor('unconfigured-fixture'), 'invalidWindow'],
  ['a window for another configured account', giro.accountKey, windowFor(fakeExtraAccounts.listed.accountKey), 'invalidWindow'],
  ['a window that ends today', giro.accountKey, { ...fakeWindow, to: '2026-02-01' }, 'invalidWindow'],
  ['a window that starts more than 90 days back', giro.accountKey, { ...fakeWindow, from: '2025-10-01' }, 'lookbackExceeded'],
  ['an impossible day', giro.accountKey, { ...fakeWindow, from: '2026-01-32' }, 'invalidWindow'],
  ['a day with a line break', giro.accountKey, { ...fakeWindow, from: '2026-01-01\n' }, 'invalidWindow'],
  ['a window that starts after its end', giro.accountKey, { ...fakeWindow, from: '2026-02-01' }, 'invalidWindow'],
  [
    'a window that ends before it starts, as after the clock went back',
    giro.accountKey,
    { accountKey: giro.accountKey, ...syncWindow(today, today) },
    'invalidWindow',
  ],
  ['a window whose end cannot be read', giro.accountKey, throwingWindow, 'invalidWindow'],
] as const)('refuses %s before contacting the bank', async (_name, accountKey, window, reason) => {
  const bank = fakeIngBank('several-accounts');
  const connection = createIngConnection(severalProfile, bank.exchange, fakeNow);
  expectSafeDiagnostic(await connection.readAccount(accountKey, window)).toEqual({ kind: 'failed', authRejected: false, reason });
  expect(bank.seen).toEqual([]);
  expect(connection.session()).toBeUndefined();
});

test('reasons never carry private data', async () => {
  const scenarios = {
    initial: 'mt940',
    repeat: 'mt940',
    empty: 'mt940',
    'empty-period': 'mt940',
    'empty-period-booking': 'mt940',
    'empty-period-continued': 'mt940',
    'empty-period-balance': 'mt940',
    challenge: 'mt940',
    interrupted: 'mt940',
    malformed: 'mt940',
    rejected: 'mt940',
    'init-rejected': 'mt940',
    'login-refusal-undecodable': 'mt940',
    'init-garbage': 'mt940',
    'statement-undecodable': 'mt940',
    'login-rejected-with-zero-system-id': 'mt940',
    'init-rejected-with-zero-system-id': 'mt940',
    'uncorrelated-message-refusal': 'mt940',
    missing: 'mt940',
    'repeated-mark': 'mt940',
    uncorrelated: 'mt940',
    unclosed: 'mt940',
    'unclear-empty': 'mt940',
    'bad-amount': 'mt940',
    'bad-booking-date': 'mt940',
    'wrong-account': 'mt940',
    'wrong-balance': 'mt940',
    'stale-balance': 'mt940',
    'redirect-bpd': 'mt940',
    'early-close': 'mt940',
    'duplicate-report': 'mt940',
    'uncorrelated-auth': 'mt940',
    'wrong-message-ref': 'mt940',
    'literal-message-ref': 'mt940',
    'unrequested-system-id': 'mt940',
    'wrong-system-ref': 'mt940',
    'sepa-refresh': 'mt940',
    'sepa-conflict': 'mt940',
    'sepa-iban-only': 'mt940',
    'sepa-iban-absent': 'mt940',
    savings: 'mt940',
    'savings-without-orders': 'mt940',
    'fixed-deposit': 'mt940',
    'foreign-currency': 'mt940',
    'other-bank': 'mt940',
    'type-absent': 'mt940',
    'type-other': 'mt940',
    'type-absent-without-statements': 'mt940',
    'type-absent-without-balance': 'mt940',
    'type-absent-withdrawn': 'mt940',
    'checking-without-statements': 'mt940',
    'several-accounts': 'mt940',
    'no-pending': 'mt940',
    'pending-wrong-account': 'mt940',
    'pending-floor': 'mt940',
    'pending-sum': 'mt940',
    'pending-frame': 'mt940',
    'pending-bad-date': 'mt940',
  } satisfies Record<IngScenario, Format>;
  const isScenario = (name: string): name is IngScenario => Object.hasOwn(scenarios, name);
  for (const scenario of Object.keys(scenarios).filter(isScenario)) {
    for (const format of scenario === 'duplicate-report' ? [scenarios[scenario]] : formats) {
      const window = scenario === 'duplicate-report' ? lastDayWindow : fakeWindow;
      const result = await createIngReader(fakeIng, fakeIngBank(scenario, format).exchange, fakeNow)(window);
      const completes =
        [
          'initial',
          'repeat',
          'empty',
          'empty-period',
          'redirect-bpd',
          'sepa-refresh',
          'sepa-iban-only',
          'literal-message-ref',
          'type-absent',
          'savings',
          'several-accounts',
          'no-pending',
        ].includes(scenario) ||
        (scenario === 'pending-floor' && format === 'camt') ||
        (scenario === 'bad-booking-date' && format === 'camt');
      expect(result.kind === 'complete').toBe(completes);
      if (result.kind !== 'complete') expectSafeDiagnostic(result);
    }
  }
  const secret = `${privateCanary} ${fakeIng.pin} ${fakeIng.userId} ${fakeIng.iban} 12,34`;
  const transport = createIngTransport(async () => {
    throw new Error(secret);
  });
  const refused = await createIngReader(fakeIng, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(refused).toEqual({ kind: 'failed', authRejected: false, reason: 'transportFailed' });
  const invalidProfile = await createIngReader({ ...fakeIng, iban: secret }, transport, fakeNow)(fakeWindow);
  expectSafeDiagnostic(invalidProfile).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidProfile' });
  const unknownError = await createIngReader(fakeIng, transport, () => {
    throw new Error(secret);
  })(fakeWindow);
  expectSafeDiagnostic(unknownError).toEqual({ kind: 'failed', authRejected: false, reason: 'unexpectedError' });
  const badWindow = {
    ...fakeWindow,
    get to(): string {
      throw new Error(secret);
    },
  };
  const invalidWindow = await createIngReader(fakeIng, transport, fakeNow)(badWindow).catch(() => undefined);
  expect(invalidWindow).toBeDefined();
  if (invalidWindow) expectSafeDiagnostic(invalidWindow).toEqual({ kind: 'failed', authRejected: false, reason: 'invalidWindow' });
});
