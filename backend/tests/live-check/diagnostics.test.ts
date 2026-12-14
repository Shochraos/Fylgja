import { describe, expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { fakeDepot, fakeIng, fakePending, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import {
  authHint,
  depotEnv,
  type LiveRun,
  type LiveScenario,
  readArgs,
  savedLine,
  unfinishedDepot,
  unfinishedRead,
  useLiveCheck,
} from '../fixtures/live-check-run';
import { databaseAvailable } from '../fixtures/test-database';

const live = useLiveCheck('perTest');

const header = /^#\d+ sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=ok$/;
const noExchange = 'No messages were exchanged with ING.';
const checkingLine = 'account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok';
const completeLine = `${fakeIng.accountKey}: complete: 2 bookings from 2026-01-01 to 2026-01-31, 2 new, 1 pending.`;
const exchangeLines = (lines: readonly string[]) => lines.filter((line) => line.startsWith('#'));

const resized = (reply: string) =>
  reply.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(reply.length).padStart(12, '0')}`);

const failFirst =
  (failure: () => Promise<unknown>) =>
  (exchange: FinTSTransport): FinTSTransport => {
    let calls = 0;
    return async (url, wire) => {
      if (++calls === 1) throw await failure();
      return exchange(url, wire);
    };
  };

async function unreadableBodyError(): Promise<unknown> {
  const transport = createIngTransport(async () => new Response('not base64!', { status: 200 }));
  return transport(ingFinTsUrl, 'HNHBK:1:3').then(
    () => {
      throw new Error('fixture transport accepted an unreadable body');
    },
    (error: unknown) => error,
  );
}

const otherDialog =
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    if (!wire.includes('HKSYN:')) return reply;
    const changed = reply.replace(/^(HNHBK:1:3\+\d{12}\+300\+[^+']+\+\d+\+)[^:+']+:/, '$1OTHER-ID:');
    if (changed === reply) throw new Error('fixture reference not found');
    return resized(changed);
  };

const editStatement =
  (change: (reply: string) => string, firstPageOnly = true) =>
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    if (!reply.includes("'HIKAZ:") || (firstPageOnly && wire.includes('PAGE?+2'))) return reply;
    const changed = change(reply);
    if (changed === reply) return reply;
    const shift = changed.length - reply.length;
    return resized(
      changed.replace(/'HIKAZ:([^+]+)\+@(\d+)@/, (_match, head: string, size: string) => `'HIKAZ:${head}+@${Number(size) + shift}@`),
    );
  };

const terminateHolder = `select pg_terminate_backend(pid, 5000) from pg_locks
  where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`;

const loseConnection =
  (exchange: FinTSTransport): FinTSTransport =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    if (wire.includes('PAGE?+2')) await live.withSql((sql) => sql.unsafe(terminateHolder));
    return reply;
  };

interface TraceCase {
  readonly scenario: LiveScenario;
  readonly wrap?: (exchange: FinTSTransport) => FinTSTransport;
  readonly before?: () => Promise<unknown>;
  readonly first?: readonly string[];
  readonly tail?: readonly (string | RegExp)[];
  readonly exchanges?: number;
  readonly accounts?: number;
  readonly hidden?: readonly string[];
}

const cases: readonly (readonly [string, TraceCase])[] = [
  [
    'the failed correlation check',
    {
      scenario: 'uncorrelated',
      first: [`${fakeIng.accountKey}: incomplete (replyUncorrelated)`, unfinishedRead],
      tail: ['failed check: orderReplyReference'],
    },
  ],
  [
    'a reference to another dialog',
    {
      scenario: 'initial',
      wrap: otherDialog,
      first: [`${fakeIng.accountKey}: failed (replyUncorrelated)`, unfinishedRead],
      tail: [
        /^#1 sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=mismatch\(dialog\)$/,
        'failed check: messageReference',
      ],
      exchanges: 1,
      hidden: ['OTHER-ID'],
    },
  ],
  [
    'an unreadable reply body',
    {
      scenario: 'initial',
      wrap: failFirst(unreadableBodyError),
      tail: [/^#1 sent HNHBK:1 .+ \| reply \(unreadable body\) \| header unavailable$/],
      exchanges: 1,
    },
  ],
  [
    'a failed transport',
    {
      scenario: 'initial',
      wrap: failFirst(async () => new Error(fakeIng.pin)),
      tail: [/^#1 sent HNHBK:1 .+ \| reply \(no usable FinTS reply\) \| header unavailable$/],
      exchanges: 1,
    },
  ],
  ['an undecodable reply', { scenario: 'init-garbage', tail: [/^#\d+ sent HNHBK:1 .+ \| reply \(undecodable\) \| header unavailable$/] }],
  [
    'the account check that failed',
    {
      scenario: 'other-bank',
      first: [`${fakeIng.accountKey}: failed (accountNotSupported)`, unfinishedRead],
      tail: ['account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=mismatch national=ok orders=ok'],
      hidden: ['12345678', '0000000042'],
    },
  ],
  [
    'the account line again when the account changes before an order',
    {
      scenario: 'type-absent-withdrawn',
      first: [`${fakeIng.accountKey}: incomplete (accountNotSupported)`, unfinishedRead],
      tail: ['account type=absent typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=missing'],
      accounts: 2,
    },
  ],
  [
    'the MT940 frame position of an unreadable statement',
    {
      scenario: 'malformed',
      first: [`${fakeIng.accountKey}: incomplete (statementUnreadable)`, unfinishedRead],
      tail: ['failed stage: statement mt940Frame', 'mt940 statement=1 line=5 of=12 expected=opening kind=:67: previous=:28C: endings=crlf'],
    },
  ],
  [
    'the MT942 frame position of a damaged pending list',
    {
      scenario: 'pending-frame',
      first: [`${fakeIng.accountKey}: incomplete (statementUnreadable)`, unfinishedRead],
      tail: ['failed stage: statement mt942Frame', 'mt942 statement=1 line=12 of=11 expected=end kind=none previous=:90C: endings=crlf'],
      hidden: [fakePending.description, 'Pending fixture', 'MT942', '-500', '5,00'],
    },
  ],
  [
    'the failed summary check for an incomplete pending list',
    {
      scenario: 'pending-sum',
      first: [`${fakeIng.accountKey}: incomplete (pendingIncomplete)`, unfinishedRead],
      tail: ['failed check: pendingDebitSum'],
      hidden: [fakePending.description, 'Pending fixture', 'MT942', '-500', '5,00', '6,00'],
    },
  ],
  [
    'the frame position of a statement line with private text',
    {
      scenario: 'initial',
      wrap: editStatement((reply) => reply.replace(':28C:00001/1\r\n', `:28C:00001/1 ${fakeIng.pin} ${fakeIng.iban}\r\n`)),
      first: [`${fakeIng.accountKey}: incomplete (statementUnreadable)`, unfinishedRead],
      tail: [
        'failed stage: statement mt940Frame',
        'mt940 statement=1 line=4 of=12 expected=sequence kind=:28C: previous=:25: endings=crlf',
      ],
    },
  ],
  [
    'the stage of an entry with private text',
    {
      scenario: 'initial',
      wrap: editStatement((reply) => reply.replace('NMSCNONREF\r\n', `NMSCNONREF/${fakeIng.pin}\r\n`), false),
      first: [`${fakeIng.accountKey}: incomplete (statementUnreadable)`, unfinishedRead],
      tail: ['failed stage: statement mt940Entry'],
    },
  ],
  [
    'no stage when a state failure replaces the unexpected error',
    { scenario: 'malformed', wrap: loseConnection, first: ['failed (stateWriteFailed)', unfinishedRead] },
  ],
  ['no stage for an amount the reader refuses', { scenario: 'bad-amount' }],
  [
    'no exchange for a halted login',
    { scenario: 'initial', before: () => live.run('init-rejected'), first: ['authHalted', authHint], tail: [noExchange], exchanges: 0 },
  ],
];

function expectTail(lines: readonly string[], tail: readonly (string | RegExp)[]): void {
  const end = lines.slice(-tail.length);
  expect(end).toHaveLength(tail.length);
  tail.forEach((expected, index) => {
    if (typeof expected === 'string') expect(end[index]).toBe(expected);
    else expect(end[index]).toMatch(expected);
  });
}

describe.skipIf(!databaseAvailable)('--diagnose', () => {
  test('adds one labelled line per exchange and one account line after the result of a complete read', async () => {
    const result = await live.run('initial', { args: [...readArgs, '--diagnose'] });
    expect(result.code).toBe(0);
    expect(result.out.slice(0, 2)).toEqual([completeLine, savedLine]);
    const trace = result.out.slice(2);
    const exchanges = exchangeLines(trace);
    expect(exchanges.length).toBe(result.counts.wire);
    expect(exchanges.length).toBeGreaterThan(2);
    for (const line of exchanges) expect(line).toMatch(header);
    expect(exchanges.map((line) => line.split(' ')[0])).toEqual(exchanges.map((_line, index) => `#${index + 1}`));
    expect(trace.filter((line) => !line.startsWith('#'))).toEqual([checkingLine]);
    const position = trace.indexOf(checkingLine);
    expect(trace[position - 1]).toStartWith('#2 sent ');
    expect(trace[position - 1]).toContain(' HKEND:');
    expect(trace[position + 1]).toStartWith('#3 sent ');
    expect(trace[0]).toStartWith('#1 sent HNHBK:1 HNVSK:998 HNVSD:999 HNSHK:2 ');
    expect(trace[0]).toContain(' HKIDN:');
    expect(trace[0]).toContain('| reply HNHBK:1 HIRMG:2 ');
    expect(trace[0]).toMatch(/ HIRMG:\d+ \[\d{4}(,\d{4})*\]/);
    for (const id of ['HIPINS', 'HISALS', 'HIKAZS']) expect(trace[0]).toMatch(new RegExp(` ${id}:\\d+ `));
    expect(trace.join('\n')).not.toContain(' ?:');
    expect(await live.count('bookings')).toBe(2);
  });

  test.each(cases)('ends an unfinished read with a trace that shows %s, labels only', async (_name, trace) => {
    await trace.before?.();
    const result: LiveRun = await live.run(trace.scenario, {
      args: [...readArgs, '--diagnose'],
      ...(trace.wrap ? { wrap: trace.wrap } : {}),
    });
    expect(result.code).toBe(1);
    if (trace.first) expect(result.out.slice(0, 2) as readonly string[]).toEqual(trace.first);
    if (trace.tail) expectTail(result.out, trace.tail);
    const exchanges = exchangeLines(result.out);
    expect(exchanges).toHaveLength(trace.exchanges ?? result.counts.wire);
    expect(exchanges).toHaveLength(result.counts.wire);
    expect(result.out.includes(noExchange)).toBe(result.counts.wire === 0);
    if (trace.accounts !== undefined) expect(result.out.filter((line) => line.startsWith('account '))).toHaveLength(trace.accounts);
    const stages = (trace.tail ?? []).filter((line): line is string => typeof line === 'string' && line.startsWith('failed stage:'));
    expect(result.out.filter((line) => line.startsWith('failed stage:'))).toEqual(stages);
    expect(result.out.filter((line) => line.startsWith('failed check:')).length).toBeLessThanOrEqual(1);
    expect(result.out.filter((line) => line.includes('header unavailable')).length).toBeLessThanOrEqual(1);
    const text = result.out.join('\n');
    for (const secret of [...(trace.hidden ?? []), privateCanary]) expect(text).not.toContain(secret);
  });

  test('depot --diagnose names the MT535 frame of a rejected answer once, and nothing after a complete one', async () => {
    const frameLine = 'mt535 line=39 of=38 expected=end kind=none previous=:16S: endings=crlf';
    const plain = await live.run('depot-frame', { env: depotEnv, args: ['depot'] });
    expect(plain.out).toEqual([`${fakeDepot.depotKey}: incomplete (depotInvalid)`, unfinishedDepot]);
    const rejected = await live.run('depot-frame', { env: depotEnv, args: ['depot', '--diagnose'] });
    expect(rejected.code).toBe(1);
    expect(rejected.out.slice(0, 2)).toEqual([...plain.out]);
    expect(rejected.out.filter((line) => line.startsWith('mt535 '))).toEqual([frameLine]);
    expect(rejected.out.at(-1)).toBe(frameLine);
    expect(rejected.out.some((line) => line.startsWith('failed stage:'))).toBe(false);
    expect(exchangeLines(rejected.out).length).toBe(rejected.counts.wire);
    const complete = await live.run('depot', { env: depotEnv, args: ['depot', '--diagnose'] });
    expect(complete.code).toBe(0);
    expect(complete.out.slice(0, 2)).toEqual([`${fakeDepot.depotKey}: complete: 2 holdings on 2026-01-31.`, savedLine]);
    expect(complete.out.some((line) => line.startsWith('mt535 '))).toBe(false);
    expect(exchangeLines(complete.out).length).toBe(complete.counts.wire);
  });
});
