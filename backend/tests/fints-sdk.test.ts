import { expect, test } from 'bun:test';
import { Message } from 'lib-fints';
import type { Segment } from 'lib-fints';
import { createOfflineReader } from '../src/banking/fints/reader';
import { fixtureCanary, syntheticBank, syntheticProfile, syntheticReader } from '../src/banking/fints/synthetic';
import type { ReadResult } from '../src/banking/fints/types';

const window = { accountKey: 'demo', from: '2026-01-01', to: '2026-01-31' };
const failed = { kind: 'failed', authRejected: false } as const;
const incomplete = { kind: 'incomplete' } as const;
const bookedBalance = { kind: 'booked', amountMinor: -7532n, currency: 'EUR', observedAt: '2026-01-31T13:45:59.000Z' } as const;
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

function readMt940Date(from: string, to: string, valueDate: string, bookingMonthDay: string) {
  const bank = syntheticBank('empty');
  return createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    const valueDateToken = valueDate.slice(2).replaceAll('-', '');
    return response.includes('HIKAZ:') ? editFirstBinary(response, payload =>
      payload.replace(':62F:', `:61:${valueDateToken}${bookingMonthDay}D12,34NMSCNONREF\r\n:62F:`)) : response;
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

test('CAMT retains exact signed decimal text beyond Number-safe minor units', async () => {
  const bank = syntheticBank('initial', 'CAMT');
  const reader = createOfflineReader(syntheticProfile, async (url, wire) => {
    const response = await bank(url, wire);
    return response.includes('HICAZ:') ? editFirstBinary(response, payload => payload.replace('>12.34</Amt>', '>900719925474099.93</Amt>')) : response;
  });
  const result = await reader(window);
  complete(result);
  expect(result.bookings.map(entry => entry.amountMinor)).toEqual([-90071992547409993n, -90071992547409993n]);
});

test.each([
  ['missing booked observation time', 'D:75,32:EUR:20260131:134559', 'D:75,32:EUR:20260131'],
  ['invalid booked observation date', 'D:75,32:EUR:20260131:134559', 'D:75,32:EUR:20260132:134559'],
  ['mismatched booked balance currency', 'D:75,32:EUR:', 'D:75,32:CAD:'],
  ['malformed booked amount', 'D:75,32:EUR:', 'D:75,32x:EUR:'],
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
