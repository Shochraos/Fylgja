import { describe, expect, test } from 'bun:test';
import type { FinTSTransport, NotedStatement, Segment } from 'lib-fints';
import { FinTSClient, FinTSConfig, Message, Mt940Parser } from 'lib-fints';
import type { IngScenario } from '../../src/banking/fints/fake-ing-bank';
import { fakeIng, fakeIngBank, fakePending, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';

const standard = [
  '',
  ':20:Pending fixture',
  ':21:Related fixture',
  ':25:50010517/0000000042',
  ':28C:0',
  ':34F:EUR0,',
  ':13D:2602011200+0100',
  ':61:2602020201D5,00NMSCNONREF',
  ':86:106?00Kartenzahlung?20SVWZ+Fixture pending',
  ':90D:1EUR5,00',
  ':90C:0EUR0,',
  '-',
  '',
];
const text = (lines: readonly string[]) => lines.join('\r\n');
const pending = (lines: readonly string[], strict = true) => new Mt940Parser(text(lines), strict, 'mt942').parse();
const without = (lines: readonly string[], line: string) => {
  const index = lines.indexOf(line);
  if (index < 0) throw new Error('Fixture line is missing');
  return [...lines.slice(0, index), ...lines.slice(index + 1)];
};
const swap = (lines: readonly string[], line: string, ...replacement: string[]) => {
  const index = lines.indexOf(line);
  if (index < 0) throw new Error('Fixture line is missing');
  return [...lines.slice(0, index), ...replacement, ...lines.slice(index + 1)];
};
const frame = standard.slice(1, -1);

function failureOf(run: () => unknown): Error & { frame?: Record<string, unknown> } {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('Expected the parser to fail');
}

describe('strict MT942 parser', () => {
  test('accepts the standard layout', () => {
    const [statement, ...rest] = pending(standard);
    expect(rest).toHaveLength(0);
    expect(statement).toMatchObject({
      transactionReference: 'Pending fixture',
      relatedReference: 'Related fixture',
      account: '50010517/0000000042',
      number: '0',
      floorLimits: [{ currency: 'EUR', mark: undefined, amountText: '0.' }],
      debitSummary: { count: 1, currency: 'EUR', amountText: '5.00' },
      creditSummary: { count: 0, currency: 'EUR', amountText: '0.' },
    });
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject({
      amountText: '-5.00',
      bookingMonthDay: '0201',
      valueDateText: '2026-02-02',
      purpose: 'Fixture pending',
    });
  });

  test('accepts a debit and a credit floor limit', () => {
    const [statement] = pending(swap(standard, ':34F:EUR0,', ':34F:EURD0,', ':34F:EURC12,5'));
    expect(statement?.floorLimits).toEqual([
      { currency: 'EUR', mark: 'D', amountText: '0.' },
      { currency: 'EUR', mark: 'C', amountText: '12.5' },
    ]);
  });

  test('accepts :13: instead of :13D:', () => {
    expect(pending(swap(standard, ':13D:2602011200+0100', ':13:2602011200'))).toHaveLength(1);
  });

  test('accepts a frame without the date line and without summaries', () => {
    const lines = without(without(without(standard, ':13D:2602011200+0100'), ':90D:1EUR5,00'), ':90C:0EUR0,');
    const [statement] = pending(lines);
    expect(statement?.debitSummary).toBeUndefined();
    expect(statement?.creditSummary).toBeUndefined();
    expect(statement?.transactions).toHaveLength(1);
  });

  test('accepts two frames in one part with an empty line between them', () => {
    const statements = pending(['', ...frame, '', ...frame, '']);
    expect(statements.map((statement) => statement.transactions.length)).toEqual([1, 1]);
  });

  test('accepts a frame with no entries', () => {
    const lines = without(without(standard, ':61:2602020201D5,00NMSCNONREF'), ':86:106?00Kartenzahlung?20SVWZ+Fixture pending');
    const [statement] = pending(swap(lines, ':90D:1EUR5,00', ':90D:0EUR0,'));
    expect(statement?.transactions).toEqual([]);
    expect(statement?.debitSummary).toEqual({ count: 0, currency: 'EUR', amountText: '0.' });
  });

  test('accepts entries with a continuation line and a multi-line :86:', () => {
    const lines = swap(
      standard,
      ':61:2602020201D5,00NMSCNONREF',
      ':61:2602020201D5,00NMSCNONREF',
      '/OCMT/EUR5,00/',
      ':86:106?00Kartenzahlung?20EREF+NOTPROVIDED',
      '?21SVWZ+Fixture pending',
      '?32Fixture merchant',
      ':61:2602030202C1,25NMSCNONREF',
    );
    const [statement] = pending(swap(lines, ':90C:0EUR0,', ':90C:1EUR1,25'));
    expect(statement?.transactions.map((transaction) => transaction.amountText)).toEqual(['-5.00', '1.25']);
    expect(statement?.transactions[0]).toMatchObject({ additionalInformation: '/OCMT/EUR5,00/', purpose: 'Fixture pending' });
  });

  const noSummaries = without(without(standard, ':90D:1EUR5,00'), ':90C:0EUR0,');
  const statementInformation = [':86:999?00Statement info?20SVWZ+STATEMENT LEVEL', 'continued', '-'];
  const fixtureEntry = { purpose: 'Fixture pending', bookingText: 'Kartenzahlung', transactionCode: '106' };

  test('keeps the terminator out of the last description in a frame without summaries', () => {
    const [statement] = pending(noSummaries);
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject(fixtureEntry);
  });

  test('keeps the terminator out of every last description in two frames without summaries', () => {
    const body = noSummaries.slice(1, -1);
    const statements = pending([
      '',
      ...body,
      '',
      ...swap(body, ':86:106?00Kartenzahlung?20SVWZ+Fixture pending', ':86:106?00Kartenzahlung?20SVWZ+Second'),
      '',
    ]);
    expect(statements.map((statement) => statement.transactions[0]?.purpose)).toEqual(['Fixture pending', 'Second']);
  });

  test('keeps the terminator out of the supplementary line of an entry without :86:', () => {
    const [statement] = pending(without(noSummaries, ':86:106?00Kartenzahlung?20SVWZ+Fixture pending'));
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]?.additionalInformation).toBe('');
    expect(statement?.transactions[0]?.purpose).toBeUndefined();
  });

  test('keeps a statement-level :86: off the last entry in a frame without summaries', () => {
    const [statement] = pending(swap(noSummaries, '-', ...statementInformation));
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject(fixtureEntry);
  });

  test('keeps a statement-level :86: off the last entry in a frame with summaries', () => {
    const [statement] = pending(swap(standard, '-', ...statementInformation));
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject(fixtureEntry);
  });

  test('attributes a lone :86: after an entry to that entry, like the frame counter', () => {
    const lines = without(noSummaries, ':86:106?00Kartenzahlung?20SVWZ+Fixture pending');
    const [statement] = pending(swap(lines, '-', ...statementInformation));
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject({ bookingText: 'Statement info', transactionCode: '999' });
  });

  test('rejects a missing :34F:', () => {
    const failure = failureOf(() => pending(without(standard, ':34F:EUR0,')));
    expect(failure.message).toBe('Unexpected MT942 statement field');
    expect(failure.frame).toMatchObject({ statement: 1, expected: 'floor', kind: ':13D:', previous: ':28C:', endings: 'crlf' });
  });

  test('rejects a missing terminator', () => {
    const failure = failureOf(() => pending(without(standard, '-')));
    expect(failure.message).toBe('Invalid MT942 statement frame');
    expect(failure.frame).toMatchObject({ statement: 1, expected: 'end', kind: 'none' });
  });

  test('rejects a whitespace-only line', () => {
    const failure = failureOf(() => pending(['', ' ', ...frame, '']));
    expect(failure.message).toBe('Unexpected MT942 statement field');
    expect(failure.frame).toMatchObject({ expected: 'reference', kind: 'text' });
  });

  test('rejects an empty part', () => {
    const failure = failureOf(() => new Mt940Parser('', true, 'mt942').parse());
    expect(failure.message).toBe('Invalid MT942 statement frame');
    expect(failure.frame).toMatchObject({ expected: 'end', lines: 0 });
  });

  test('rejects a :90D: with a bad value', () => {
    const lines = swap(standard, ':90D:1EUR5,00', ':90D:1EUR5.00');
    expect(failureOf(() => pending(lines, false)).message).toBe('Invalid MT942 field');
    const strict = failureOf(() => pending(lines));
    expect(strict.message).toBe('Unexpected MT942 statement field');
    expect(strict.frame).toMatchObject({ expected: 'terminator', kind: ':90D:' });
  });

  test('rejects a :34F: with a bad value outside the strict frame', () => {
    expect(failureOf(() => pending(swap(standard, ':34F:EUR0,', ':34F:EURX0,'), false)).message).toBe('Invalid MT942 field');
  });

  test('rejects a :61: the parser cannot count', () => {
    const lines = swap(standard, ':61:2602020201D5,00NMSCNONREF', ':61:2602020201D5,00NMSCNONREF//');
    const failure = failureOf(() => pending(lines));
    expect(failure).toBeInstanceOf(SyntaxError);
    expect(failure.message).toBe('Incomplete MT940 entry');
  });

  test('rejects a :61: whose customer reference is longer than SWIFT allows', () => {
    const lines = swap(standard, ':61:2602020201D5,00NMSCNONREF', ':61:2602020201D5,00NMSC0123456789ABCDEFG');
    expect(failureOf(() => pending(lines)).message).toBe('Incomplete MT940 entry');
  });

  test('MT940 mode skips the MT942 fields', () => {
    const [statement] = new Mt940Parser(text(standard)).parse();
    expect(statement?.floorLimits).toBeUndefined();
    expect(statement?.debitSummary).toBeUndefined();
    expect(statement?.creditSummary).toBeUndefined();
    expect(statement?.transactions).toHaveLength(1);
    expect(failureOf(() => new Mt940Parser(text(standard), true).parse()).message).toBe('Unexpected MT940 statement field');
  });
});

const formats = ['mt940', 'camt'] as const;
type Format = (typeof formats)[number];
const wrapper: Record<Format, string> = {
  mt940: 'MT942 statement parsing failed',
  camt: 'CAMT pending parsing failed',
};

async function readPending(scenario: IngScenario, format: Format, exchange?: (bank: FinTSTransport) => FinTSTransport) {
  const bank = fakeIngBank(scenario, format);
  const client = new FinTSClient(
    FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517', fakeIng.userId, fakeIng.pin),
    exchange ? exchange(bank.exchange) : bank.exchange,
  );
  await client.synchronize();
  return client.getAccountStatements('0000000042', new Date(fakeWindow.from), new Date(fakeWindow.to), format === 'camt');
}

async function failedRead(scenario: IngScenario, format: Format) {
  const failure: unknown = await readPending(scenario, format).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(failure instanceof Error)) throw new Error('Expected the statement read to fail');
  expect(failure.message).not.toContain(privateCanary);
  return failure;
}

const noted = (response: { notedStatements?: NotedStatement[] }) => {
  if (!response.notedStatements) throw new Error('Pending statements are missing');
  return response.notedStatements;
};

const statementSegment: Record<Format, string> = { mt940: 'HIKAZ', camt: 'HICAZ' };
const trailer = "'HNHBS:";

function withLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

function editStatementReply(format: Format, edit: (wire: string) => string, edited: string[]) {
  return (bank: FinTSTransport): FinTSTransport =>
    async (url, request) => {
      const response = await bank(url, request);
      if (!request.includes('PAGE?+2') || !response.includes(`'${statementSegment[format]}:`)) return response;
      const changed = withLength(edit(response));
      if (changed === response) throw new Error('Fixture mutation did not change data');
      edited.push(changed);
      return changed;
    };
}

function appendEmptyPending(wire: string): string {
  const end = wire.lastIndexOf(trailer);
  if (end < 0) throw new Error('Fixture reply has no trailer');
  return `${wire.slice(0, end)}+@0@${wire.slice(end)}`;
}

function editPendingPart(change: (part: string) => string) {
  return (wire: string) => {
    const end = wire.lastIndexOf(trailer);
    const prefix = [...wire.matchAll(/@(\d+)@/g)].find((match) => match.index + match[0].length + Number(match[1]) === end);
    if (!prefix) throw new Error('Fixture reply has no pending part');
    const start = prefix.index + prefix[0].length;
    const part = change(wire.slice(start, end));
    return `${wire.slice(0, prefix.index)}@${part.length}@${part}${wire.slice(end)}`;
  };
}

function replaceOnce(part: string, search: string, replacement: string): string {
  if (part.split(search).length !== 2) throw new Error('Fixture text is not unique');
  return part.replace(search, replacement);
}

const decodedNoted = (wire: string, format: Format) =>
  Message.decode(wire).findSegment<Segment & { notedTransactions?: unknown }>(statementSegment[format])?.notedTransactions;

describe('pending part of the simulated ING statement answer', () => {
  test('MT940 answer yields the pending fixture', async () => {
    const response = await readPending('initial', 'mt940');
    expect(response.statements.length).toBeGreaterThan(0);
    const [statement, ...rest] = noted(response);
    expect(rest).toHaveLength(0);
    expect(statement).toMatchObject({
      relatedReference: privateCanary,
      account: '50010517/0000000042',
      floorLimits: [{ currency: 'EUR', mark: undefined, amountText: '0.' }],
      debitSummary: { count: 1, currency: 'EUR', amountText: '5.00' },
      creditSummary: { count: 0, currency: 'EUR', amountText: '0.' },
    });
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject({
      amountText: `-${(Number(-fakePending.amountMinor) / 100).toFixed(2)}`,
      bookingMonthDay: fakePending.bookingDate.slice(5).replace('-', ''),
      valueDateText: fakePending.valueDate,
      purpose: fakePending.description,
    });
  });

  test('CAMT answer yields the pending fixture', async () => {
    const response = await readPending('initial', 'camt');
    expect(response.statements.length).toBeGreaterThan(0);
    const [statement, ...rest] = noted(response);
    expect(rest).toHaveLength(0);
    expect(statement).toMatchObject({ account: fakeIng.iban, accountCurrency: 'EUR' });
    expect(Object.hasOwn(statement ?? {}, 'openingBalance')).toBe(false);
    expect(Object.hasOwn(statement ?? {}, 'closingBalance')).toBe(false);
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]).toMatchObject({
      amountText: '-5.00',
      currency: fakePending.currency,
      bookingDateText: fakePending.bookingDate,
      valueDateText: fakePending.valueDate,
      purpose: fakePending.description,
    });
  });

  test('exports the pending fixture values', () => {
    expect(fakePending).toEqual({
      amountMinor: -500n,
      currency: 'EUR',
      bookingDate: '2026-02-01',
      valueDate: '2026-02-02',
      description: 'Fixture pending',
    });
  });

  test.each(formats)('%s answer without the pending element yields no pending statements', async (format) => {
    const response = await readPending('no-pending', format);
    expect(response.statements.length).toBeGreaterThan(0);
    expect(response.notedStatements).toEqual([]);
  });

  test.each(formats)('%s pending-frame answer fails with the pending wrapper message', async (format) => {
    const failure = await failedRead('pending-frame', format);
    expect(failure.message).toBe(wrapper[format]);
  });

  test('MT942 wrapper keeps the strict parser error as the cause', async () => {
    const failure = await failedRead('pending-frame', 'mt940');
    expect(failure.cause).toBeInstanceOf(SyntaxError);
    expect(failure.cause instanceof Error && failure.cause.message).toBe('Invalid MT942 statement frame');
  });

  test('MT940 pending scenarios reach the reader or fail in the library', async () => {
    const wrongAccount = noted(await readPending('pending-wrong-account', 'mt940'));
    expect(wrongAccount.map((statement) => statement.account)).toEqual(['50010517/0000000041']);
    const floor = noted(await readPending('pending-floor', 'mt940'));
    expect(floor[0]?.floorLimits).toEqual([{ currency: 'EUR', mark: 'D', amountText: '10.00' }]);
    expect(floor[0]?.debitSummary).toBeUndefined();
    expect(floor[0]?.creditSummary).toBeUndefined();
    const sum = noted(await readPending('pending-sum', 'mt940'));
    expect(sum[0]?.debitSummary).toEqual({ count: 1, currency: 'EUR', amountText: '6.00' });
    const badDate = await failedRead('pending-bad-date', 'mt940');
    expect(badDate.message).toBe(wrapper.mt940);
    expect(badDate.cause instanceof Error && badDate.cause.message).toBe('Invalid MT940 date');
  });

  test('CAMT pending scenarios reach the reader or fail in the library', async () => {
    const wrongAccount = noted(await readPending('pending-wrong-account', 'camt'));
    expect(wrongAccount.map((statement) => statement.account)).toEqual(['DE43500105170000000041']);
    const floor = noted(await readPending('pending-floor', 'camt'));
    expect(floor[0]?.transactions).toHaveLength(1);
    expect((await failedRead('pending-sum', 'camt')).message).toBe(wrapper.camt);
    expect((await failedRead('pending-bad-date', 'camt')).message).toBe(wrapper.camt);
  });

  test.each([
    ['mt940', ''],
    ['camt', ['']],
  ] as const)('%s answer with an empty pending element yields no pending statements', async (format, shape) => {
    const edited: string[] = [];
    const response = await readPending('no-pending', format, editStatementReply(format, appendEmptyPending, edited));
    expect(edited).toHaveLength(1);
    expect(decodedNoted(edited[0] ?? '', format)).toEqual(shape);
    expect(response.statements.length).toBeGreaterThan(0);
    expect(response.notedStatements).toEqual([]);
  });

  const pendingDates = '<BookgDt><Dt>2026-02-01</Dt></BookgDt><ValDt><Dt>2026-02-02</Dt></ValDt>';
  test.each([
    ['only a booking date', pendingDates, '<BookgDt><Dt>2026-02-01</Dt></BookgDt>', '2026-02-01', undefined],
    ['only a value date', pendingDates, '<ValDt><Dt>2026-02-02</Dt></ValDt>', undefined, '2026-02-02'],
    ['no entry count', '<TxsSummry><TtlNtries><NbOfNtries>1</NbOfNtries></TtlNtries></TxsSummry>', '', '2026-02-01', '2026-02-02'],
  ] as const)('CAMT pending entry with %s is accepted', async (_name, search, replacement, bookingDate, valueDate) => {
    const edited: string[] = [];
    const response = await readPending(
      'initial',
      'camt',
      editStatementReply(
        'camt',
        editPendingPart((part) => replaceOnce(part, search, replacement)),
        edited,
      ),
    );
    expect(edited).toHaveLength(1);
    const [statement, ...rest] = noted(response);
    expect(rest).toHaveLength(0);
    expect(statement?.transactions).toHaveLength(1);
    expect(statement?.transactions[0]?.amountText).toBe('-5.00');
    expect(statement?.transactions[0]?.bookingDateText).toBe(bookingDate);
    expect(statement?.transactions[0]?.valueDateText).toBe(valueDate);
  });
});
