import { expect, test } from 'bun:test';
import { Message } from 'lib-fints';
import type { Segment } from 'lib-fints';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow, privateCanary } from '../src/banking/fints/fake-ing-bank';
import { createIngReader } from '../src/banking/fints/ing-reader';
import type { ReadResult, ReadWindow } from '../src/banking/fints/types';

const failed = { kind: 'failed', authRejected: false } as const;
const incomplete = { kind: 'incomplete' } as const;
const bookedBalance = { kind: 'booked', amountMinor: 8000n, currency: 'EUR', observedAt: '2026-02-01T12:34:56.000Z' } as const;
const purchase = { entryStatus: 'booked', amountMinor: -1234n, currency: 'EUR', bookingDate: '2026-01-06', valueDate: '2026-01-07' } as const;
const refund = { entryStatus: 'booked', amountMinor: 1n, currency: 'EUR', bookingDate: '2026-01-29', valueDate: '2026-01-30' } as const;
const formats = ['mt940', 'camt'] as const;
type Format = typeof formats[number];

function complete(result: ReadResult): asserts result is Extract<ReadResult, { kind: 'complete' }> {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') throw new Error('Synthetic ING read did not complete');
}

function updateLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

function editFirstBinary(wire: string, change: (payload: string) => string): string {
  const prefix = /@(\d+)@/.exec(wire);
  if (!prefix) throw new Error('Fixture reply is missing its booked payload');
  const start = prefix.index + prefix[0].length;
  const end = start + Number(prefix[1]);
  const payload = change(wire.slice(start, end));
  return updateLength(`${wire.slice(0, prefix.index)}@${payload.length}@${payload}${wire.slice(end)}`);
}

function replace(wire: string, search: string | RegExp, replacement: string): string {
  const edited = wire.replace(search, replacement);
  if (edited === wire) throw new Error('Fixture mutation did not change data');
  return edited;
}

async function editReplies(
  format: Format, scenario: 'initial' | 'repeat' | 'empty',
  edit: (response: string, continued: boolean) => string, window = fakeWindow, clock = fakeNow,
) {
  const bank = fakeIngBank(scenario, format, window);
  let edited = 0;
  let editFailure: Error | undefined;
  const result = await createIngReader(fakeIng, async (url, request) => {
    const response = await bank.exchange(url, request);
    try {
      const changed = edit(response, request.includes('PAGE?+2'));
      if (changed !== response) edited++;
      return changed;
    } catch (error) {
      editFailure = new Error('Fixture response edit failed', { cause: error });
      throw editFailure;
    }
  }, clock)(window);
  if (editFailure) throw editFailure;
  expect(edited).toBeGreaterThan(0);
  return result;
}

function editStatement(
  format: Format, scenario: 'initial' | 'repeat' | 'empty',
  change: (payload: string, continued: boolean) => string, window = fakeWindow,
) {
  return editReplies(format, scenario, (response, continued) => /'HI(?:KAZ|CAZ):/.test(response)
    ? editFirstBinary(response, payload => change(payload, continued)) : response, window);
}

function readMt940Date(from: string, to: string, valueDate: string, bookingMonthDay: string, today: string) {
  const window: ReadWindow = { ...fakeWindow, from, to };
  const shortValue = valueDate.slice(2).replaceAll('-', '');
  const shortTo = to.slice(2).replaceAll('-', '');
  return editReplies('mt940', 'empty', response => {
    if (response.includes("'HISAL:") && to !== '2026-02-01') {
      return updateLength(replace(response, 'C:80,00:EUR:20260201', `C:80,00:EUR:${to.replaceAll('-', '')}`));
    }
    return response.includes("'HIKAZ:") ? editFirstBinary(response, payload => replace(payload, `:62F:C${shortTo}EUR100,00`,
      `:61:${shortValue}${bookingMonthDay}D12,34NMSCNONREF\r\n:62F:C${shortTo}EUR87,66`)) : response;
  }, window, () => new Date(`${today}T12:00:00Z`));
}

test.each([
  ['2026-01-31', '2026-02-01', '2026-01-31', '0201', '2026-02-01', '2026-02-02'],
  ['2026-01-31', '2026-02-01', '2026-02-01', '0131', '2026-01-31', '2026-02-02'],
  ['2025-12-31', '2026-01-01', '2025-12-31', '0101', '2026-01-01', '2026-01-02'],
  ['2025-12-31', '2026-01-01', '2026-01-01', '1231', '2025-12-31', '2026-01-02'],
  ['2028-02-01', '2028-03-01', '2028-02-28', '0229', '2028-02-29', '2028-03-02'],
] as const)('resolves MT940 booking in %s through %s, keeping value date %s and MMDD %s', async (from, to, valueDate, monthDay, bookingDate, today) => {
  const result = await readMt940Date(from, to, valueDate, monthDay, today);
  complete(result);
  expect(result.bookings).toEqual([{ bookingDate, valueDate, entryStatus: 'booked', currency: 'EUR', amountMinor: -1234n }]);
});

test.each([
  ['2026-01-07', '2026-01-31', '2026-01-07', '0106', '2026-02-01'],
  ['2028-02-28', '2028-03-01', '2028-03-01', '0230', '2028-03-02'],
] as const)('rejects MT940 dates without one valid booking in %s through %s (value %s, MMDD %s)', async (from, to, valueDate, monthDay, today) => {
  expect(await readMt940Date(from, to, valueDate, monthDay, today)).toEqual(incomplete);
});

const shop = { ...purchase, description: 'Fixture shop' };
const credit = { ...refund, description: 'Fixture refund' };

for (const format of formats) {
  test(`${format}: follows 3040 and retains both twins and the one-cent refund on repeat`, async () => {
    const order = format === 'mt940' ? 'HKKAZ' : 'HKCAZ';
    async function read(scenario: 'initial' | 'repeat', session?: string) {
      const bank = fakeIngBank(scenario, format);
      const statementHeaders: Array<{ dialogId: string; msgNr: number }> = [];
      const result = await createIngReader(fakeIng, async (url, wire) => {
        const request = Message.decode(wire);
        const header = request.findSegment<Segment & { dialogId: string; msgNr: number }>('HNHBK');
        if (header && request.findSegment(order)) statementHeaders.push({ dialogId: header.dialogId, msgNr: header.msgNr });
        return bank.exchange(url, wire);
      }, fakeNow)(fakeWindow, session);
      complete(result);
      const dialogId = statementHeaders[0]?.dialogId;
      if (!dialogId || dialogId === '0') throw new Error('Statement requests did not use an open ING dialog');
      expect(statementHeaders).toEqual([{ dialogId, msgNr: 2 }, { dialogId, msgNr: 3 }]);
      return result;
    }
    const first = await read('initial');
    expect(first.bookings).toEqual([shop, shop]);
    expect(first.balance).toEqual(bookedBalance);
    expect(first.session).not.toContain(privateCanary);
    const repeat = await read('repeat', first.session);
    expect(repeat.bookings).toEqual([shop, shop, credit]);
    expect(repeat.balance).toEqual(bookedBalance);
  });

  test(`${format}: accepts an empty or historical statement with a newer booked balance`, async () => {
    const empty = await createIngReader(fakeIng, fakeIngBank('empty', format).exchange, fakeNow)(fakeWindow);
    complete(empty);
    expect(empty.bookings).toEqual([]);
    expect(empty.balance).toEqual(bookedBalance);
    const window = { ...fakeWindow, to: '2026-01-28' };
    const bank = fakeIngBank('repeat', format, window);
    let sawHistoricalClosing = false;
    const historical = await createIngReader(fakeIng, async (url, request) => {
      const response = await bank.exchange(url, request);
      if (request.includes('PAGE?+2')) {
        sawHistoricalClosing = response.includes(format === 'mt940' ? ':62F:C260128EUR75,32' : '>75.32</Amt>');
      }
      return response;
    }, fakeNow)(window);
    expect(sawHistoricalClosing).toBe(true);
    complete(historical);
    expect(historical.bookings).toEqual([shop, shop]);
    expect(historical.balance).toEqual(bookedBalance);
  });

  const continuationMutations = format === 'mt940' ? [
    ['wrong carry', (page: string) => replace(replace(page, 'EUR87,66', 'EUR87,67'), 'EUR75,32', 'EUR75,33')],
    ['wrong page number', (page: string) => replace(page, ':28C:00001/2', ':28C:00001/3')],
    ['not marked final', (page: string) => replace(page, ':62F:', ':62M:')],
  ] as const : [
    ['wrong carry', (page: string) => replace(replace(page, '>87.66</Amt>', '>87.67</Amt>'), '>75.32</Amt>', '>75.33</Amt>')],
    ['wrong page number', (page: string) => replace(page, '<PgNb>2</PgNb>', '<PgNb>3</PgNb>')],
    ['not marked final', (page: string) => replace(page, '<LastPgInd>true', '<LastPgInd>false')],
  ] as const;
  test.each(continuationMutations)(`${format}: rejects an individually balanced continuation with %s`, async (_name, mutate) => {
    const result = await editStatement(format, 'initial', (payload, continued) => continued ? mutate(payload) : payload,
      { ...fakeWindow, to: '2026-01-30' });
    expect(result).toEqual(incomplete);
  });

  test(`${format}: reconciles consecutive periods but not a gap with matching balances`, async () => {
    const read = (gap: boolean) => editStatement(format, 'repeat', (payload, continued) => {
      if (format === 'mt940') {
        if (!continued) return replace(payload, ':62M:', ':62F:');
        const nextPeriod = replace(replace(payload, ':20:Example archive', ':20:Next archive'), ':28C:00001/2', ':28C:00002/1');
        return replace(replace(nextPeriod, ':60M:C260106', gap ? ':60F:C260107' : ':60F:C260106'), '2601070106D', '2601070108D');
      }
      if (!continued) return replace(payload, '<LastPgInd>false', '<LastPgInd>true');
      const nextPeriod = replace(replace(replace(payload, '<Id>Archive/fixture</Id>', '<Id>Next archive</Id>'),
        '<PgNb>2</PgNb>', '<PgNb>1</PgNb>'), '<ElctrncSeqNb>1</ElctrncSeqNb>', '<ElctrncSeqNb>2</ElctrncSeqNb>');
      const opening = gap ? replace(nextPeriod, '<Dt><Dt>2026-01-06</Dt>', '<Dt><Dt>2026-01-07</Dt>') : nextPeriod;
      return replace(opening, '<BookgDt><Dt>2026-01-06', '<BookgDt><Dt>2026-01-08');
    });
    const consecutive = await read(false);
    complete(consecutive);
    expect(consecutive.bookings).toEqual([shop, { ...shop, bookingDate: '2026-01-08' }, credit]);
    expect(consecutive.balance).toEqual(bookedBalance);
    expect(await read(true)).toEqual(incomplete);
  });

  test.each([
    ['90071992547409.91', '90071992547509.91', '90071992547509.90', -9007199254740991n],
    ['900719925474099.93', '900719925474199.93', '900719925474199.92', -90071992547409993n],
  ] as const)(`${format}: preserves exact debit %s and rejects a one-cent contradiction`, async (debit, opening, wrongOpening, expected) => {
    const read = (openingText: string) => editStatement(format, 'empty', payload => {
      if (format === 'mt940') {
        return replace(replace(payload, ':60F:C251231EUR100,00', `:60F:C251231EUR${openingText.replace('.', ',')}`),
          ':62F:', `:61:2601070106D${debit.replace('.', ',')}NMSCNONREF\r\n:62F:`);
      }
      return replace(replace(replace(payload, '>100.00</Amt>', `>${openingText}</Amt>`), '<NbOfNtries>0', '<NbOfNtries>1'),
        '</Rpt>', `<Ntry><Amt Ccy="EUR">${debit}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>` +
        '<BookgDt><Dt>2026-01-06</Dt></BookgDt><ValDt><Dt>2026-01-07</Dt></ValDt></Ntry></Rpt>');
    });
    const exact = await read(opening);
    complete(exact);
    expect(exact.bookings.map(booking => booking.amountMinor)).toEqual([expected]);
    expect(exact.balance).toEqual(bookedBalance);
    expect(await read(wrongOpening)).toEqual(incomplete);
  });
}

test.each([
  ['missing 3040 mark', '3040::More'],
  ['unrecognized warning', '3010::No rows'],
] as const)('rejects an incomplete page: %s', async (_name, replacement) => {
  expect(await editReplies('mt940', 'initial', response => response.includes('3040::More:PAGE?+2')
    ? updateLength(replace(response, '3040::More:PAGE?+2', replacement)) : response)).toEqual(incomplete);
});

test.each([
  ['dropped booking', /:61:[^\r\n]+\r\n:86:[^\r\n]+\r\n/, ''],
  ['garbled booking tag', ':61:', ':67:'],
  ['altered booking sign', '0106D12,34', '0106C12,34'],
  ['wrong statement account', ':25:50010517/0000000042', ':25:50010517/0000000041'],
  ['wrong funds code', '0106D12,34', '0106DZ12,34'],
  ['missing booked opening', /:60F:[^\r\n]+\r\n/, ''],
  ['missing booked closing', /:62M:[^\r\n]+\r\n/, ''],
  ['unrecognized net-zero booking', ':62M:', ':67:2601070106D0,00NMSCNONREF\r\n:62M:'],
] as const)('MT940 rejects %s', async (_name, search, replacement) => {
  const result = await editStatement('mt940', 'initial', (payload, continued) => continued ? payload : replace(payload, search, replacement));
  expect(result).toEqual(incomplete);
});

test.each([
  ['booking to booked balance mismatch', '>12.34</Amt>', '>12.35</Amt>'],
  ['wrong report account', `<IBAN>${fakeIng.iban}</IBAN>`, '<IBAN>DE43500105170000000041</IBAN>'],
  ['available closing instead of booked', '<Cd>CLBD</Cd>', '<Cd>CLAV</Cd>'],
  ['duplicate booked type', '<Cd>CLBD</Cd>', '<Cd>OPBD</Cd>'],
  ['missing booked opening', /<Bal>.*?<\/Bal>/, ''],
  ['missing booked date', '<Dt><Dt>2025-12-31</Dt></Dt>', ''],
  ['invalid booked date', '<Dt>2025-12-31</Dt>', '<Dt>2025-12-32</Dt>'],
  ['invalid booked sign', '<CdtDbtInd>CRDT</CdtDbtInd>', '<CdtDbtInd>unknown</CdtDbtInd>'],
  ['invalid booked currency', 'Ccy="EUR">100.00', 'Ccy="USD">100.00'],
  ['report entry count mismatch despite matching sums', '<NbOfNtries>1</NbOfNtries>', '<NbOfNtries>2</NbOfNtries>'],
] as const)('CAMT rejects %s', async (_name, search, replacement) => {
  const result = await editStatement('camt', 'initial', (payload, continued) => continued ? payload : replace(payload, search, replacement));
  expect(result).toEqual(incomplete);
});

test('MT940 reconciles reversal of credit and reversal of debit with the EUR funds code', async () => {
  const result = await editStatement('mt940', 'empty', payload => replace(payload, ':62F:C260130EUR100,00',
    ':61:2601070106RCR1,23NMSCNONREF\r\n:61:2601080107RDR3,57NMSCNONREF\r\n:62F:C260130EUR102,34'),
  { ...fakeWindow, to: '2026-01-30' });
  complete(result);
  expect(result.bookings.map(booking => booking.amountMinor)).toEqual([-123n, 357n]);
});

test.each([
  ['MT940 missing booking date', 'mt940', ':61:2601070106D', ':61:260107D'],
  ['MT940 malformed value date', 'mt940', ':61:2601070106D', ':61:2602310106D'],
  ['MT940 unsupported currency', 'mt940', 'EUR100,00', 'CAD100,00'],
  ['CAMT pending entry', 'camt', '<Cd>BOOK</Cd>', '<Cd>PDNG</Cd>'],
  ['CAMT missing value date', 'camt', '<ValDt><Dt>2026-01-07</Dt></ValDt>', ''],
  ['CAMT missing currency', 'camt', '<Amt Ccy="EUR">12.34', '<Amt>12.34'],
  ['CAMT fraction beyond EUR scale', 'camt', '>12.34</Amt>', '>12.345</Amt>'],
] as const)('rejects rather than normalizes invalid data: %s', async (_name, format, search, replacement) => {
  const result = await editStatement(format, 'initial', (payload, continued) => continued ? payload : replace(payload, search, replacement));
  expect(result).toEqual(incomplete);
});

test.each([
  ['invalid booked observation date', 'C:80,00:EUR:20260201', 'C:80,00:EUR:20260132'],
  ['mismatched booked balance currency', 'C:80,00:EUR:', 'C:80,00:CAD:'],
  ['malformed booked amount', 'C:80,00:EUR:', 'C:80,00x:EUR:'],
] as const)('does not substitute a noted balance when the booked balance is invalid: %s', async (_name, search, replacement) => {
  expect(await editReplies('mt940', 'empty', response => response.includes("'HISAL:")
    ? updateLength(replace(response, search, replacement)) : response)).toEqual(failed);
});

test.each(formats)('%s: interruption throws on the continuation exchange, not the first page', async format => {
  const bank = fakeIngBank('interrupted', format);
  let interrupted = false;
  const result = await createIngReader(fakeIng, async (url, request) => {
    try {
      return await bank.exchange(url, request);
    } catch (error) {
      interrupted = request.includes('PAGE?+2');
      throw error;
    }
  }, fakeNow)(fakeWindow);
  expect(result).toEqual(incomplete);
  expect(interrupted).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test.each(formats)('%s: a malformed continuation returns a payload but no complete batch', async format => {
  const bank = fakeIngBank('malformed', format);
  let payloadReturned = false;
  const result = await createIngReader(fakeIng, async (url, request) => {
    const response = await bank.exchange(url, request);
    if (request.includes('PAGE?+2')) payloadReturned = /'HI(?:KAZ|CAZ):/.test(response);
    return response;
  }, fakeNow)(fakeWindow);
  expect(result).toEqual(incomplete);
  expect(payloadReturned).toBe(true);
  expect(bank.seen.at(-1)).toBe(format === 'mt940' ? 'HKKAZ:next' : 'HKCAZ:next');
});

test('classifies approval, stopped pages, parser errors and auth rejection with no raw output or SDK logging', () => {
  const bankFile = new URL('../src/banking/fints/fake-ing-bank.ts', import.meta.url).pathname;
  const readerFile = new URL('../src/banking/fints/ing-reader.ts', import.meta.url).pathname;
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
    env: { TZ: 'Pacific/Kiritimati' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  expect(exitCode).toBe(0);
  expect(stderr.length).toBe(0);
  const output = stdout.toString();
  for (const sensitive of [fakeIng.pin, fakeIng.iban, fakeIng.userId, privateCanary]) expect(output.includes(sensitive)).toBe(false);
  expect(output.trim().split('\n')).toEqual([
    '{"kind":"actionRequired"}', '{"kind":"incomplete"}', '{"kind":"incomplete"}',
    '{"kind":"failed","authRejected":true}', '{"kind":"incomplete"}', 'FinTS exchange failed', 'FinTS transport must be injected',
  ]);
});
