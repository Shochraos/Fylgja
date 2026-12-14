import { expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { FinTSClient, FinTSConfig, Mt940Parser } from 'lib-fints';
import { frameSummary } from '../../src/banking/fints/failure-stage';
import { fakeIng, fakeIngBank, fakeWindow, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import { describeDiagnostic } from '../../src/live-check/diagnostic-trace';
import { editFirstBinary } from '../fixtures/ing-wire';

test('classifies approval, stopped pages, parser errors and auth rejection with no raw output or SDK logging', () => {
  const bankFile = new URL('../../src/banking/fints/fake-ing-bank.ts', import.meta.url).pathname;
  const readerFile = new URL('../../src/banking/fints/ing-reader.ts', import.meta.url).pathname;
  const script = `
    import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from ${JSON.stringify(bankFile)};
    import { createIngReader } from ${JSON.stringify(readerFile)};
    import { CustomerMessage, HttpClient } from 'lib-fints';
    for (const [scenario, format] of [['challenge', 'mt940'], ['interrupted', 'mt940'], ['malformed', 'mt940'], ['rejected', 'mt940'], ['malformed', 'camt']]) {
      const result = await createIngReader(fakeIng, fakeIngBank(scenario, format).exchange, fakeNow)(fakeWindow);
      console.log(JSON.stringify(result.kind === 'complete' ? { kind: result.kind } : result));
    }
    const message = new CustomerMessage();
    message.addSegment({ header: { segId: 'HKSYN', segNr: 0, version: 3 }, mode: 0 });
    const client = new HttpClient('https://synthetic-bank.invalid/fints', true, true, async () => {
      throw new Error(privateCanary);
    });
    try { await client.sendMessage(message); } catch (error) { console.log(error.message); }
    try { await new HttpClient('https://synthetic-bank.invalid/fints').sendMessage(message); }
    catch (error) { console.log(error.message); }
  `;
  const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, '--no-env-file', '-e', script], {
    env: { TZ: 'Pacific/Kiritimati' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(exitCode).toBe(0);
  expect(stderr.length).toBe(0);
  const output = stdout.toString();
  for (const sensitive of [fakeIng.pin, fakeIng.iban, fakeIng.userId, privateCanary]) expect(output.includes(sensitive)).toBe(false);
  expect(output.trim().split('\n')).toEqual([
    '{"kind":"actionRequired","reason":"approvalRequired"}',
    '{"kind":"incomplete","reason":"transportFailed"}',
    '{"kind":"incomplete","reason":"statementUnreadable"}',
    '{"kind":"failed","authRejected":true,"reason":"loginRejected"}',
    '{"kind":"incomplete","reason":"statementUnreadable"}',
    'FinTS exchange failed',
    'FinTS transport must be injected',
  ]);
});

const strictEntry = [':61:2601070106D12,34NMSCNONREF', ':86:106?00Kartenzahlung?20EREF+NOTPROVIDED', '?21SVWZ+Fixture shop'];
const strictReport = (entries: readonly string[] = strictEntry, extra: readonly string[] = [], number = '00001/1') => [
  ':20:Example archive',
  ':25:50010517/0000000042',
  `:28C:${number}`,
  ':60F:C251231EUR100,00',
  ...entries,
  ':62F:C260131EUR87,66',
  ...extra,
  '-',
];
const strictParse = (lines: readonly string[], end = '\r\n') => new Mt940Parser(lines.join('\r\n') + end, true).parse();

test('strict MT940 joins a multi-line description into one entry', () => {
  const [statement] = strictParse(strictReport([...strictEntry, '?32Fixture merchant']));
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]).toMatchObject({
    bookingText: 'Kartenzahlung',
    e2eReference: 'NOTPROVIDED',
    purpose: 'Fixture shop',
    remoteName: 'Fixture merchant',
  });
});

test.each([
  ['with a description', [':61:2601070106D12,34NMSCNONREF', '/OCMT/EUR12,34/', ...strictEntry.slice(1)], 'Fixture shop'],
  ['without a description', [':61:2601070106D12,34NMSCNONREF//BANKREF', '/OCMT/EUR12,34/'], undefined],
] as const)('strict MT940 accepts a supplementary entry line %s', (_name, entries, purpose) => {
  const [statement] = strictParse(strictReport(entries));
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]?.additionalInformation).toBe('/OCMT/EUR12,34/');
  expect(statement?.transactions[0]?.purpose).toBe(purpose);
});

test.each([
  ['a purpose keyword without text', ['?20EREF+NOTPROVIDED', '?21ABCD+', '?22SVWZ+Rent'], 'NOTPROVIDED'],
  ['an end-to-end keyword without text', ['?20EREF+', '?21SVWZ+Rent'], ''],
  ['an empty subfield', ['?20EREF+NOTPROVIDED', '?21', '?22SVWZ+Rent'], 'NOTPROVIDED'],
] as const)('strict MT940 reads remittance text with %s', (_name, subfields, e2eReference) => {
  const entry = [strictEntry[0] ?? '', ':86:166?00Gutschrift', ...subfields];
  const [statement] = strictParse(strictReport(entry));
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]).toMatchObject({ e2eReference, purpose: 'Rent' });
});

test.each([
  ['without a bank reference', 'INV/2026/01', 'INV/2026/01', ''],
  ['with a bank reference', 'INV/2026/01//0123456789ABCDEF', 'INV/2026/01', '0123456789ABCDEF'],
  ['of the full length', '0123456789ABCDEF//BANKREF', '0123456789ABCDEF', 'BANKREF'],
] as const)('strict MT940 reads a customer reference with single slashes %s', (_name, references, customerReference, bankReference) => {
  const [statement] = strictParse(strictReport([`:61:2601070106D12,34NMSC${references}`, ...strictEntry.slice(1)]));
  expect(statement?.transactions[0]).toMatchObject({ customerReference, bankReference });
});

// Remittance text that the bank wraps to the start of a line can look like an entry line. SWIFT limits the
// references of a real entry to 16 characters each and its supplementary line to 34, so the strict parser
// refuses longer ones instead of reading payer text as an entry (layouts from the #72 audit's probe).
test.each([
  ['a customer reference over 16 characters', [':61:2601070106D12,34NMSC0123456789ABCDEFG', ...strictEntry.slice(1)]],
  ['a bank reference over 16 characters', [':61:2601070106D12,34NMSCNONREF//0123456789ABCDEFG', ...strictEntry.slice(1)]],
  ['a supplementary line over 34 characters', [strictEntry[0] ?? '', `/OCMT/${'X'.repeat(29)}`, ...strictEntry.slice(1)]],
  [
    'wrapped payer text with a one-digit amount',
    [':61:2601040104C9,NMSCflat ?253B fixture Rent January fla?26t 3B f', ...strictEntry.slice(1)],
  ],
  [
    'wrapped payer text with a six-digit amount',
    [':61:2601040104C999999,NMSC?25t ?26ABWA+Fixture Ultimate Debto?27r', ...strictEntry.slice(1)],
  ],
] as const)('strict MT940 refuses an entry line with %s', (_name, entries) => {
  expect(() => strictParse(strictReport(entries))).toThrow('Incomplete MT940 entry');
  expect(() => new Mt940Parser(`${strictReport(entries).join('\r\n')}\r\n`).parse()).not.toThrow();
});

test('strict MT940 accepts entry fields at their SWIFT maximum lengths', () => {
  const entry = [':61:2601070106D12,34NMSC0123456789ABCDEF//FEDCBA9876543210', `/OCMT/${'X'.repeat(28)}`];
  const [statement] = strictParse(strictReport([...entry, ...strictEntry.slice(1)]));
  expect(statement?.transactions[0]).toMatchObject({ customerReference: '0123456789ABCDEF', bankReference: 'FEDCBA9876543210' });
  expect(statement?.transactions[0]?.additionalInformation).toHaveLength(34);
});

test('strict MT940 accepts several statements in one portion', () => {
  const credit = [':61:2601300129C0,01NMSCNONREF', ':86:166?20SVWZ+Fixture refund'];
  const statements = strictParse([
    ...strictReport(),
    ...strictReport([...strictEntry, ...credit], [], '00002/1'),
    ...strictReport([], [], '00003/1'),
  ]);
  expect(statements.map((statement) => statement.transactions.length)).toEqual([1, 2, 0]);
  expect(statements.map((statement) => statement.number)).toEqual(['00001/1', '00002/1', '00003/1']);
});

const twoEntries = [...strictEntry, ...strictEntry];

test.each([
  ['a leading empty line', ['', ...strictReport()], '\r\n', [1]],
  ['several leading empty lines', ['', '', '', ...strictReport()], '\r\n', [1]],
  ['an empty line between statements', [...strictReport(), '', ...strictReport(twoEntries, [], '00002/1')], '\r\n', [1, 2]],
  [
    'empty lines before, between and after statements',
    ['', ...strictReport([]), '', '', ...strictReport(twoEntries, [], '00002/1'), '', ...strictReport(strictEntry, [], '00003/1'), ''],
    '\r\n',
    [0, 2, 1],
  ],
  ['an empty line after the last terminator', strictReport(), '\r\n\r\n', [1]],
  ['empty lines after the last terminator without a final line break', [...strictReport(twoEntries), '', ''], '', [2]],
] as const)('strict MT940 accepts %s', (_name, lines, end, counts) => {
  const input = lines.join('\r\n') + end;
  expect(new Mt940Parser(input, true).parse().map((statement) => statement.transactions.length)).toEqual([...counts]);
  expect(new Mt940Parser(input).parse().map((statement) => statement.transactions.length)).toEqual([...counts]);
});

test.each([true, false])('MT940 with strict=%p accepts the optional statement fields without changing the entries', (strict) => {
  const report = strictReport(strictEntry, [
    ':64:C260131EUR87,66',
    ':65:C260201EUR87,66',
    ':65:C260202EUR87,66',
    ':86:Statement note',
    'continued note',
  ]);
  const lines = [report[0] ?? '', ':21:NONREF', ...report.slice(1)];
  const [statement] = new Mt940Parser(`${lines.join('\r\n')}\r\n`, strict).parse();
  expect(statement?.relatedReference).toBe('NONREF');
  expect(statement?.availableBalance?.amountText).toBe('87.66');
  expect(statement?.forwardBalances?.map((balance) => balance.dateText)).toEqual(['2026-02-01', '2026-02-02']);
  expect(statement?.transactions).toHaveLength(1);
  expect(statement?.transactions[0]).toMatchObject({ transactionCode: '106', purpose: 'Fixture shop' });
});

const strictRejections = [
  ['a stray field between entries', strictReport([...strictEntry, ':67:2601070106D0,00NMSCNONREF', ...strictEntry])],
  ['a stray line after the closing balance', strictReport(strictEntry, ['stray'])],
  ['a blank line', strictReport([...strictEntry, ''])],
  ['a second supplementary entry line', strictReport([strictEntry[0] ?? '', '/OCMT/EUR12,34/', 'stray', ...strictEntry.slice(1)])],
  ['a description before any entry', strictReport(strictEntry.slice(1))],
  ['a second entry description', strictReport([...strictEntry, ':86:999?20Second'])],
  ['a terminator inside the entries', strictReport([...strictEntry, '-'])],
  ['a missing terminator', strictReport().slice(0, -1)],
  ['an entry after the terminator', [...strictReport(), ...strictEntry]],
  ['a missing opening balance', strictReport().filter((line) => !line.startsWith(':60F:'))],
  ['a missing closing balance', strictReport().filter((line) => !line.startsWith(':62F:'))],
  ['a missing statement number', strictReport().filter((line) => !line.startsWith(':28C:'))],
  ['an entry the tokenizer cannot fully read', strictReport([':61:2601070106D12,34NMSCNONREF//', ...strictEntry.slice(1)])],
] as const;

test.each(strictRejections)('strict MT940 rejects %s', (_name, lines) => {
  expect(() => strictParse(lines)).toThrow(SyntaxError);
  expect(() => new Mt940Parser(`${lines.join('\r\n')}\r\n`).parse()).not.toThrow();
});

test.each([
  ['a statement number without a page', '00001', ''],
  ['a statement number with a page', '00001/1', ''],
  ['a five-digit statement number without a page', '12345', '\r\n'],
  ['a statement number without a page', '1', '\r\n'],
] as const)('strict MT940 accepts %s %s, ending with %j', (_name, number, end) => {
  const statements = strictParse([...strictReport(strictEntry, [], number), ...strictReport([], [], '00002')], end);
  expect(statements.map((statement) => [statement.number, statement.transactions.length])).toEqual([
    [number, 1],
    ['00002', 0],
  ]);
});

test.each([
  ['a statement number with six digits', strictReport(strictEntry, [], '123456'), '\r\n'],
  ['a statement page with six digits', strictReport(strictEntry, [], '00001/123456'), '\r\n'],
  ['a statement number with an empty page', strictReport(strictEntry, [], '00001/'), '\r\n'],
  ['a statement number with text', strictReport(strictEntry, [], '00001A'), ''],
  ['text after the last terminator', [...strictReport(), 'stray'], ''],
  ['a terminator followed by text', [...strictReport().slice(0, -1), '-stray'], ''],
] as const)('strict MT940 rejects %s', (_name, lines, end) => {
  expect(() => strictParse(lines, end)).toThrow(SyntaxError);
});

const frameFailure = (input: string) => {
  try {
    new Mt940Parser(input, true).parse();
  } catch (error) {
    return error;
  }
  throw new Error('Fixture MT940 portion passed the strict parser');
};
const frameLine = (input: string) =>
  describeDiagnostic(frameSummary(new Error('MT940 statement parsing failed', { cause: frameFailure(input) })));
const crlf = (lines: readonly string[], end = '\r\n') => lines.join('\r\n') + end;

test.each([
  [
    'a blank line between entries',
    crlf(strictReport([...strictEntry, '', ...strictEntry])),
    'mt940 statement=1 line=8 of=13 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'a :NS: line after :86:',
    crlf(strictReport([strictEntry[0] ?? '', strictEntry[1] ?? '', `:NS:01${privateCanary}`])),
    'mt940 statement=1 line=7 of=9 expected=closing kind=colonText previous=:86: endings=crlf',
  ],
  [
    'a portion with LF-only endings',
    `${strictReport().join('\n')}\n`,
    'mt940 statement=1 line=1 of=1 expected=reference kind=:20: previous=none endings=lf',
  ],
  [
    'a portion with CR-only endings',
    `${strictReport().join('\r')}\r`,
    'mt940 statement=1 line=1 of=1 expected=reference kind=:20: previous=none endings=cr',
  ],
  [
    'a line feed inside a description',
    crlf(strictReport()).replace('\r\n?21', '\n?21'),
    'mt940 statement=1 line=6 of=8 expected=closing kind=:86: previous=:61: endings=mixed',
  ],
  [
    'a missing terminator before the next statement',
    crlf([...strictReport().slice(0, -1), ...strictReport([], [], '00002')]),
    'mt940 statement=1 line=9 of=14 expected=terminator kind=:20: previous=:62F: endings=crlf',
  ],
  [
    'a terminator followed by text',
    crlf([...strictReport().slice(0, -1), `-${privateCanary}`]),
    'mt940 statement=1 line=9 of=9 expected=terminator kind=dashText previous=:62F: endings=crlf',
  ],
  [
    'a text line after the terminator',
    crlf([...strictReport(), `stray ${privateCanary}`]),
    'mt940 statement=2 line=10 of=10 expected=reference kind=text previous=dash endings=crlf',
  ],
  [
    'a statement number with text',
    crlf(strictReport(strictEntry, [], `00001${privateCanary}`)),
    'mt940 statement=1 line=3 of=9 expected=sequence kind=:28C: previous=:25: endings=crlf',
  ],
  [
    'input ending before the opening balance',
    crlf(strictReport().slice(0, 3)),
    'mt940 statement=1 line=4 of=3 expected=end kind=none previous=:28C: endings=crlf',
  ],
  [
    'input without any line break',
    `:20:${privateCanary}`,
    'mt940 statement=1 line=2 of=1 expected=end kind=none previous=:20: endings=none',
  ],
  [
    'a wrapped description line that starts with a colon',
    crlf(strictReport([...strictEntry, `:Rechnung ${privateCanary}`])),
    'mt940 statement=1 line=8 of=10 expected=closing kind=colonText previous=text endings=crlf',
  ],
  [
    'a second text line after a supplementary entry line',
    crlf(strictReport([strictEntry[0] ?? '', '/OCMT/EUR12,34/', `stray ${privateCanary}`, ...strictEntry.slice(1)])),
    'mt940 statement=1 line=7 of=11 expected=closing kind=text previous=text endings=crlf',
  ],
  ['an empty portion', '', 'mt940 statement=1 line=1 of=0 expected=end kind=none previous=none endings=none'],
  [
    'an empty line before the closing balance',
    crlf(strictReport([...strictEntry, ''])),
    'mt940 statement=1 line=8 of=10 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'an empty line after the reference',
    crlf(['', strictReport()[0] ?? '', '', ...strictReport().slice(1)]),
    'mt940 statement=1 line=3 of=11 expected=account kind=blank previous=:20: endings=crlf',
  ],
  [
    'an empty line before the terminator',
    crlf([...strictReport().slice(0, -1), '', '-']),
    'mt940 statement=1 line=9 of=10 expected=terminator kind=blank previous=:62F: endings=crlf',
  ],
  [
    'an empty line between entries of a statement after an empty separator',
    crlf(['', ...strictReport(), '', ...strictReport([...strictEntry, '', ...strictEntry], [], '00002/1')]),
    'mt940 statement=2 line=19 of=24 expected=closing kind=blank previous=text endings=crlf',
  ],
  [
    'a whitespace-only line before the reference',
    crlf([' ', ...strictReport()]),
    'mt940 statement=1 line=1 of=10 expected=reference kind=text previous=none endings=crlf',
  ],
  [
    'a whitespace-only line between statements',
    crlf([...strictReport(), '\t', ...strictReport()]),
    'mt940 statement=2 line=10 of=19 expected=reference kind=text previous=dash endings=crlf',
  ],
  [
    'text after an empty line after the terminator',
    crlf([...strictReport(), '', `stray ${privateCanary}`]),
    'mt940 statement=2 line=11 of=11 expected=reference kind=text previous=blank endings=crlf',
  ],
  ['a portion of one empty line', '\r\n', 'mt940 statement=1 line=2 of=1 expected=end kind=none previous=blank endings=crlf'],
  ['a portion of only empty lines', '\r\n\r\n\r\n', 'mt940 statement=1 line=4 of=3 expected=end kind=none previous=blank endings=crlf'],
  [
    'a stray field in the second statement',
    crlf([...strictReport(), ...strictReport([...strictEntry, `:67:${privateCanary}`])]),
    'mt940 statement=2 line=17 of=19 expected=closing kind=:67: previous=text endings=crlf',
  ],
] as const)('strict MT940 reports where the frame check failed after %s', (_name, input, line) => {
  const failure = frameFailure(input);
  expect(failure).toBeInstanceOf(SyntaxError);
  expect(['Invalid MT940 statement frame', 'Unexpected MT940 statement field']).toContain(failure instanceof Error ? failure.message : '');
  expect(frameLine(input)).toBe(line);
  const frame = failure instanceof Error && 'frame' in failure ? failure.frame : undefined;
  expect(Object.isFrozen(frame)).toBe(true);
  expect(Object.keys(frame ?? {}).sort()).toEqual(['endings', 'expected', 'kind', 'lines', 'line', 'previous', 'statement'].sort());
  expect(JSON.stringify(frame)).not.toContain(privateCanary);
  expect(line).not.toContain(privateCanary);
});

test.each(strictRejections)('strict MT940 names a frame position or none after %s', (_name, lines) => {
  const failure = frameFailure(crlf(lines));
  const framed = failure instanceof Error && 'frame' in failure;
  expect(framed).toBe(failure instanceof Error && failure.message !== 'Incomplete MT940 entry');
});

test.each(strictRejections)('keeps the strict MT940 parser error as the cause after %s', async (_name, lines) => {
  const bank = fakeIngBank('initial');
  const exchange: FinTSTransport = async (url, request) => {
    const response = await bank.exchange(url, request);
    return response.includes("'HIKAZ:") ? editFirstBinary(response, () => `${lines.join('\r\n')}\r\n`) : response;
  };
  const client = new FinTSClient(
    FinTSConfig.forFirstTimeUse(fakeIng.productId, '1', ingFinTsUrl, '50010517', fakeIng.userId, fakeIng.pin),
    exchange,
  );
  await client.synchronize();
  const failure: unknown = await client.getAccountStatements('0000000042', new Date(fakeWindow.from), new Date(fakeWindow.to), false).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(failure instanceof Error && failure.message).toBe('MT940 statement parsing failed');
  expect(failure instanceof Error && failure.cause).toBeInstanceOf(SyntaxError);
});
