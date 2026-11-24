import { expect, test } from 'bun:test';
import { Message } from 'lib-fints';
import type { Segment } from 'lib-fints';
import { createOfflineReader } from '../src/banking/fints/reader';
import { fixtureCanary, syntheticBank, syntheticProfile, syntheticReader } from '../src/banking/fints/synthetic';
import type { ReadResult } from '../src/banking/fints/types';

const window = { accountKey: 'demo', from: '2026-01-01', to: '2026-01-31' };
const failed = { kind: 'failed', authRejected: false } as const;
const incomplete = { kind: 'incomplete' } as const;
const bookedBalance = { kind: 'booked', amountMinor: 7532n, currency: 'EUR', observedAt: '2026-01-31T13:45:59.000Z' } as const;
const purchase = { entryStatus: 'booked', amountMinor: -1234n, currency: 'EUR', bookingDate: '2026-01-06', valueDate: '2026-01-07', description: 'Demo shop' } as const;
const refund = { entryStatus: 'booked', amountMinor: 1n, currency: 'EUR', bookingDate: '2026-01-29', valueDate: '2026-01-30', description: 'Demo refund' } as const;

function complete(result: ReadResult): asserts result is Extract<ReadResult, { kind: 'complete' }> {
  expect(result.kind).toBe('complete');
  if (result.kind !== 'complete') {
    throw new Error('Synthetic read did not complete');
  }
}

function updateLength(wire: string): string {
  return wire.replace(/^(HNHBK:1:3\+)\d{12}/, `$1${String(wire.length).padStart(12, '0')}`);
}

function editFirstBinary(wire: string, change: (payload: string) => string): string {
  const prefix = /@(\d+)@/.exec(wire);
  if (!prefix) {
    throw new Error('Synthetic wire has no binary field');
  }
  const start = prefix.index + prefix[0].length;
  const end = start + Number(prefix[1]);
  const payload = change(wire.slice(start, end));
  return updateLength(`${wire.slice(0, prefix.index)}@${payload.length}@${payload}${wire.slice(end)}`);
}

type Format = Parameters<typeof syntheticBank>[1];

function editStatement(format: Format, scenario: 'initial' | 'repeat' | 'empty', change: (payload: string, continuation: boolean) => string) {
  const bank = syntheticBank(scenario, format);
  return createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    return /HI(?:KAZ|CAZ):/.test(response) ? editFirstBinary(response, payload => change(payload, wire.includes('PAGE_2'))) : response;
  });
}

function readMt940Date(from: string, to: string, valueDate: string, bookingMonthDay: string) {
  const bank = syntheticBank('empty');
  return createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    const valueDateToken = valueDate.slice(2).replaceAll('-', '');
    if (response.includes('HISAL:') && to === '2026-01-31') {
      return updateLength(response.replace('C:100,00:EUR:20260131', 'C:87,66:EUR:20260131'));
    }
    return response.includes('HIKAZ:') ? editFirstBinary(response, payload =>
      payload.replace(/:62F:.*EUR100,00/, close => `:61:${valueDateToken}${bookingMonthDay}D12,34NMSCNONREF\r\n${close.replace('100,00', '87,66')}`)) : response;
  })({ ...window, from, to });
}

test.each([
  ['2026-01-31', '2026-02-01', '2026-01-31', '0201', '2026-02-01'],
  ['2026-01-31', '2026-02-01', '2026-02-01', '0131', '2026-01-31'],
  ['2025-12-31', '2026-01-01', '2025-12-31', '0101', '2026-01-01'],
  ['2025-12-31', '2026-01-01', '2026-01-01', '1231', '2025-12-31'],
  ['2027-02-28', '2028-03-01', '2028-02-28', '0229', '2028-02-29'],
  ['2023-02-28', '2024-03-01', '2024-01-31', '0229', '2024-02-29'],
] as const)('resolves MT940 booking in %s through %s, keeping value date %s and MMDD %s', async (from, to, valueDate, monthDay, bookingDate) => {
  const result = await readMt940Date(from, to, valueDate, monthDay);
  complete(result);
  expect(result.bookings).toEqual([{ bookingDate, valueDate, entryStatus: 'booked', currency: 'EUR', amountMinor: -1234n }]);
});

test.each([
  ['2025-01-06', '2026-01-06', '2026-01-07', '0106'],
  ['2026-01-07', '2026-01-31', '2026-01-07', '0106'],
  ['2028-02-28', '2028-03-01', '2028-03-01', '0230'],
] as const)('rejects MT940 dates without one valid booking in %s through %s (value %s, MMDD %s)', async (from, to, valueDate, monthDay) => {
  expect(await readMt940Date(from, to, valueDate, monthDay)).toEqual(incomplete);
});

for (const format of ['MT940', 'CAMT'] as const) {
  test(`${format}: the SDK follows 3040, keeps both twins and restores BPD/UPD on repeat`, async () => {
    const first = await createOfflineReader(syntheticProfile, syntheticBank('initial', format))(window);
    complete(first);
    expect(first.bookings).toEqual([purchase, purchase]);
    expect(first.balance).toEqual(bookedBalance);
    expect(first.session.includes(fixtureCanary)).toBe(false);

    const bank = syntheticBank('repeat', format);
    const initVersions: Array<[number, number, boolean]> = [];
    const statementMessages: number[] = [];
    const repeat = await createOfflineReader(syntheticProfile, async (url, wire) => {
      const message = Message.decode(wire);
      const versions = message.findSegment<Segment & { bpdVersion: number; updVersion: number }>('HKVVB');
      if (versions) {
        initVersions.push([versions.bpdVersion, versions.updVersion, !!message.findSegment('HKSYN')]);
      }
      const header = message.findSegment<Segment & { msgNr: number }>('HNHBK');
      if (header && message.findSegment(format === 'MT940' ? 'HKKAZ' : 'HKCAZ')) {
        statementMessages.push(header.msgNr);
      }
      return bank(url, wire);
    })(window, first.session);
    complete(repeat);
    expect(repeat.bookings).toEqual([purchase, purchase, refund]);
    expect(repeat.balance).toEqual({ ...bookedBalance, amountMinor: 7533n });
    expect(repeat.session).toBe(first.session);
    expect(initVersions).toEqual([[7, 11, false], [7, 11, false]]);
    expect(statementMessages).toEqual([2, 3]);
  });
}

test('reads the requested window and accepts an explicit empty statement with a booked balance', async () => {
  const empty = await syntheticReader('initial')({ ...window, from: '2026-01-08', to: '2026-01-28' });
  complete(empty);
  expect(empty.bookings).toEqual([]);
  expect(empty.balance).toEqual(bookedBalance);
  const refundOnly = await syntheticReader('repeat')({ ...window, from: '2026-01-28' });
  complete(refundOnly);
  expect(refundOnly.bookings).toEqual([refund]);
  expect(refundOnly.balance).toEqual({ ...bookedBalance, amountMinor: 7533n });
});

test('refuses unknown account, malformed dates, reverse windows and invalid session before the transport', async () => {
  let requests = 0;
  const bank = syntheticBank('initial');
  const reader = createOfflineReader(syntheticProfile, (url, wire) => {
    requests++;
    return bank(url, wire);
  });
  for (const invalid of [
    { ...window, accountKey: 'other' }, { ...window, from: '2026-02-29' },
    { ...window, from: '2026-01-01\n' }, { ...window, from: '2026-02-01' },
  ]) {
    expect(await reader(invalid)).toEqual(failed);
  }
  expect(await reader(window, JSON.stringify([1, 'other', syntheticProfile.iban, syntheticProfile.systemId, 7, 11, ['HKKAZ']]))).toEqual(failed);
  expect(await reader(window, 'null')).toEqual(failed);
  expect(requests).toBe(0);
});

test.each([
  ['missing 3040 mark', '+3040::Further entries:PAGE_2', '+3040::Further entries'],
  ['unrecognized warning', '+3040::Further entries:PAGE_2', '+3010::No rows'],
] as const)('rejects an incomplete page: %s', async (_name, search, replacement) => {
  const bank = syntheticBank('initial');
  const reader = createOfflineReader(syntheticProfile, async (url, wire) => updateLength((await bank(url, wire)).replace(search, replacement)));
  expect(await reader(window)).toEqual(incomplete);
});

test('does not treat a success acknowledgement without the continuation payload as a completed read', async () => {
  const bank = syntheticBank('initial');
  const reader = createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    if (wire.includes('PAGE_2')) {
      return updateLength(response.replace(/HIKAZ:[\s\S]*(?=HNHBS:)/, ''));
    }
    return response;
  });
  expect(await reader(window)).toEqual(incomplete);
});

test.each([
  ['dropped booking', /:61:[^\r\n]+\r\n:86:[^\r\n]+\r\n/, ''],
  ['garbled booking tag', ':61:', ':67:'],
  ['altered booking sign', '0106D12,34', '0106C12,34'],
  ['wrong statement account', `:25:${syntheticProfile.iban}`, ':25:DE00000000000000000041'],
  ['wrong funds code', '0106D12,34', '0106DZ12,34'],
  ['missing booked opening', /:60F:[^\r\n]+\r\n/, ''],
  ['missing booked closing', /:62M:[^\r\n]+\r\n/, ''],
  ['unrecognized net-zero booking', ':62M:', ':67:2601070106D0,00NMSCNONREF\r\n:62M:'],
] as const)('MT940 rejects %s', async (_name, search, replacement) => {
  expect(await editStatement('MT940', 'initial', payload => payload.replace(search, replacement))(window)).toEqual(incomplete);
});

test.each([
  ['booking to booked balance mismatch', '>12.34</Amt>', '>12.35</Amt>'],
  ['wrong report account', `<IBAN>${syntheticProfile.iban}</IBAN>`, '<IBAN>DE00000000000000000041</IBAN>'],
  ['available closing instead of booked', '<Cd>CLBD</Cd>', '<Cd>CLAV</Cd>'],
  ['duplicate booked type', '<Cd>CLBD</Cd>', '<Cd>OPBD</Cd>'],
  ['missing booked opening', /<Bal>.*?<\/Bal>/, ''],
  ['missing booked date', '<Dt><Dt>2025-12-31</Dt></Dt>', ''],
  ['invalid booked date', '<Dt>2025-12-31</Dt>', '<Dt>2025-12-32</Dt>'],
  ['invalid booked sign', '<CdtDbtInd>CRDT</CdtDbtInd>', '<CdtDbtInd>unknown</CdtDbtInd>'],
  ['invalid booked currency', 'Ccy="EUR">100.00', 'Ccy="USD">100.00'],
  ['report entry count mismatch despite matching sums', '<NbOfNtries>1</NbOfNtries>', '<NbOfNtries>2</NbOfNtries>'],
] as const)('CAMT rejects %s', async (_name, search, replacement) => {
  expect(await editStatement('CAMT', 'initial', payload => payload.replace(search, replacement))(window)).toEqual(incomplete);
});

for (const format of ['MT940', 'CAMT'] as const) {
  test(`${format}: accepts explicitly empty and historical bookings without comparing to a newer balance`, async () => {
    const empty = await createOfflineReader(syntheticProfile, syntheticBank('empty', format))(window);
    complete(empty);
    expect(empty.bookings).toEqual([]);
    expect(empty.balance).toEqual({ ...bookedBalance, amountMinor: 10000n });
    const historical = await editStatement(format, 'repeat', (payload, continuation) => {
      if (continuation) {
        expect(payload).toContain(format === 'MT940' ? ':62F:C260128EUR75,32' : '>75.32</Amt>');
      }
      return payload;
    })({ ...window, to: '2026-01-28' });
    complete(historical);
    expect(historical.bookings).toEqual([purchase, purchase]);
    expect(historical.balance).toEqual({ ...bookedBalance, amountMinor: 7533n });
  });

  test(`${format}: compares HISAL only at the fixture's shared booked point`, async () => {
    const bank = syntheticBank('initial', format);
    const read = (time: string) => createOfflineReader(syntheticProfile, async (url, wire) => {
      const response = await bank(url, wire);
      return updateLength(response.replace('C:75,32:EUR:20260131:134559', `C:75,33:EUR:20260131:${time}`));
    })(window);
    expect(await read('134559')).toEqual(failed);
    const later = await read('134600');
    complete(later);
    expect(later.balance).toEqual({ ...bookedBalance, amountMinor: 7533n, observedAt: '2026-01-31T13:46:00.000Z' });
  });

  test(`${format}: rejects an individually balanced continuation with wrong carry or sequencing`, async () => {
    const mutations = format === 'MT940' ? [
      (page: string) => page.replace('EUR86,66', 'EUR86,67').replace('EUR75,32', 'EUR75,33'),
      (page: string) => page.replace(':28C:1/2', ':28C:1/3'),
      (page: string) => page.replace(':62F:', ':62M:'),
    ] : [
      (page: string) => page.replace('>86.66</Amt>', '>86.67</Amt>').replace('>75.32</Amt>', '>75.33</Amt>'),
      (page: string) => page.replace('<PgNb>2</PgNb>', '<PgNb>3</PgNb>'),
      (page: string) => page.replace('<LastPgInd>true', '<LastPgInd>false'),
    ];
    for (const mutate of mutations) {
      const result = await editStatement(format, 'initial', (payload, continuation) => continuation ? mutate(payload) : payload)(
        { ...window, to: '2026-01-30' },
      );
      expect(result).toEqual(incomplete);
    }
  });

  test(`${format}: reconciles consecutive periods but not a gap with matching balances`, async () => {
    const read = (gap: boolean) => editStatement(format, 'repeat', (payload, continuation) => {
      if (format === 'MT940') {
        return continuation ? payload.replace(':20:DEMO', ':20:DEMO2').replace(':28C:1/2', ':28C:2/1')
          .replace(':60M:C260106', gap ? ':60F:C260107' : ':60F:C260106').replace('2601070106D', '2601070108D')
          : payload.replace(':62M:', ':62F:');
      }
      return continuation ? payload.replace('<Id>DEMO</Id>', '<Id>DEMO2</Id>').replace('<PgNb>2</PgNb>', '<PgNb>1</PgNb>')
        .replace('<ElctrncSeqNb>1</ElctrncSeqNb>', '<ElctrncSeqNb>2</ElctrncSeqNb>')
        .replace('<Dt>2026-01-06</Dt>', gap ? '<Dt>2026-01-07</Dt>' : '<Dt>2026-01-06</Dt>')
        .replace('<BookgDt><Dt>2026-01-06', '<BookgDt><Dt>2026-01-08')
        : payload.replace('<LastPgInd>false', '<LastPgInd>true');
    })(window);
    const consecutive = await read(false);
    complete(consecutive);
    expect(consecutive.bookings).toEqual([purchase, { ...purchase, bookingDate: '2026-01-08' }, refund]);
    expect(consecutive.balance.amountMinor).toBe(7533n);
    expect(await read(true)).toEqual(incomplete);
  });

  test.each([
    ['90071992547409.91', '90071992547509.91', '90071992547509.90', -9007199254740991n],
    ['900719925474099.93', '900719925474199.93', '900719925474199.92', -90071992547409993n],
  ] as const)(`${format}: preserves exact debit %s and rejects a one-cent contradiction`, async (debit, opening, wrongOpening, expected) => {
    const read = (openingText: string) => editStatement(format, 'empty', payload => {
      if (format === 'MT940') {
        return payload.replace(':60F:C251231EUR100,00', `:60F:C251231EUR${openingText.replace('.', ',')}`)
          .replace(':62F:', `:61:2601070106D${debit.replace('.', ',')}NMSCNONREF\r\n:62F:`);
      }
      return payload.replace('>100.00</Amt>', `>${openingText}</Amt>`).replace('<NbOfNtries>0', '<NbOfNtries>1')
        .replace('</Rpt>', `<Ntry><Amt Ccy="EUR">${debit}</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>` +
          '<BookgDt><Dt>2026-01-06</Dt></BookgDt><ValDt><Dt>2026-01-07</Dt></ValDt></Ntry></Rpt>');
    })(window);
    const exact = await read(opening);
    complete(exact);
    expect(exact.bookings.map(booking => booking.amountMinor)).toEqual([expected]);
    expect(exact.balance.amountMinor).toBe(10000n);
    expect(await read(wrongOpening)).toEqual(incomplete);
  });
}

test('MT940 reconciles reversal of credit and reversal of debit with the EUR funds code', async () => {
  const result = await editStatement('MT940', 'empty', payload => payload.replace(':62F:C260130EUR100,00',
    ':61:2601070106RCR1,23NMSCNONREF\r\n:61:2601080107RDR3,57NMSCNONREF\r\n:62F:C260130EUR102,34'))(
    { ...window, to: '2026-01-30' },
  );
  complete(result);
  expect(result.bookings.map(booking => booking.amountMinor)).toEqual([-123n, 357n]);
});

test('a long spaced account key can restore its own session without being serialized', async () => {
  const accountKey = '  ' + 'synthetic local label '.repeat(12) + ' ';
  const profile = { ...syntheticProfile, accountKey };
  const readWindow = { ...window, accountKey };
  const first = await createOfflineReader(profile, syntheticBank('initial'))(readWindow);
  complete(first);
  expect(first.session).not.toContain('synthetic local label');
  const repeat = await createOfflineReader(profile, syntheticBank('repeat'))(readWindow, first.session);
  complete(repeat);
  expect(repeat.bookings).toEqual([purchase, purchase, refund]);
  const otherKey = accountKey.trim();
  expect(await createOfflineReader({ ...profile, accountKey: otherKey }, syntheticBank('repeat'))(
    { ...window, accountKey: otherKey }, first.session,
  )).toEqual(failed);
});

test('stops when a later page repeats a continuation mark or rejects authentication', async () => {
  const bank = syntheticBank('initial');
  for (const [code, expected] of [
    ['3040::Further entries:PAGE_2', incomplete],
    ['9942::Login rejected', { kind: 'failed', authRejected: true }],
  ] as const) {
    let statementRequests = 0;
    const reader = createOfflineReader(syntheticProfile, async (url, wire) => {
      if (wire.includes('HKKAZ:')) {
        statementRequests++;
      }
      const response = await bank(url, wire);
      return wire.includes('PAGE_2') ? updateLength(response.replace('0020::Order executed', code)) : response;
    });
    expect(await reader(window)).toEqual(expected);
    expect(statementRequests).toBe(2);
  }
});

test.each([
  ['MT940 missing booking date', 'MT940', ':61:2601070106D', ':61:260107D'],
  ['MT940 malformed value date', 'MT940', ':61:2601070106D', ':61:2602310106D'],
  ['MT940 unsupported currency', 'MT940', 'EUR100,00', 'CAD100,00'],
  ['CAMT pending entry', 'CAMT', '<Cd>BOOK</Cd>', '<Cd>PDNG</Cd>'],
  ['CAMT missing value date', 'CAMT', '<ValDt><Dt>2026-01-07</Dt></ValDt>', ''],
  ['CAMT missing currency', 'CAMT', '<Amt Ccy="EUR">12.34', '<Amt>12.34'],
  ['CAMT fraction beyond EUR scale', 'CAMT', '>12.34</Amt>', '>12.345</Amt>'],
] as const)('rejects rather than normalizes invalid data: %s', async (_name, format, search, replacement) => {
  const bank = syntheticBank('initial', format);
  const reader = createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    return /HI(?:KAZ|CAZ):/.test(response) ? editFirstBinary(response, payload => payload.replace(search, replacement)) : response;
  });
  expect(await reader(window)).toEqual(incomplete);
});

test.each([
  ['missing booked observation time', 'C:100,00:EUR:20260131:134559', 'C:100,00:EUR:20260131'],
  ['invalid booked observation date', 'C:100,00:EUR:20260131:134559', 'C:100,00:EUR:20260132:134559'],
  ['mismatched booked balance currency', 'C:100,00:EUR:', 'C:100,00:CAD:'],
  ['malformed booked amount', 'C:100,00:EUR:', 'C:100,00x:EUR:'],
  ['unselected sub-account balance', `${syntheticProfile.accountNumber}:02:280:`, `${syntheticProfile.accountNumber}:01:280:`],
] as const)('does not substitute a noted balance when the booked balance is invalid: %s', async (_name, search, replacement) => {
  const bank = syntheticBank('empty');
  const reader = createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    return response.includes('HISAL:') ? updateLength(response.replace(search, replacement)) : response;
  });
  expect(await reader(window)).toEqual(failed);
});

test('classifies approval, stopped pages, parser errors and auth rejection with no raw output or SDK logging', () => {
  const file = new URL('../src/banking/fints/synthetic.ts', import.meta.url).pathname;
  const script = `
    import { syntheticReader, syntheticBank, syntheticProfile, fixtureCanary } from ${JSON.stringify(file)};
    import { createOfflineReader } from ${JSON.stringify(new URL('../src/banking/fints/reader.ts', import.meta.url).pathname)};
    import { CustomerMessage, HttpClient } from 'lib-fints';
    const window = ${JSON.stringify(window)};
    for (const scenario of ['challenge', 'interrupted', 'parseError', 'authRejected']) {
      console.log(JSON.stringify(await syntheticReader(scenario)(window)));
    }
    console.log(JSON.stringify(await createOfflineReader(syntheticProfile, syntheticBank('parseError', 'CAMT'))(window)));
    const message = new CustomerMessage();
    message.addSegment({ header: { segId: 'HKSYN', segNr: 0, version: 3 }, mode: 0 });
    const client = new HttpClient('https://synthetic-bank.invalid/fints', true, true, async () => {
      throw new Error(fixtureCanary);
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
  expect(output.includes(fixtureCanary)).toBe(false);
  expect(output.trim().split('\n')).toEqual([
    '{"kind":"actionRequired"}', '{"kind":"incomplete"}', '{"kind":"incomplete"}',
    '{"kind":"failed","authRejected":true}', '{"kind":"incomplete"}', 'FinTS exchange failed', 'FinTS transport must be injected',
  ]);
});
