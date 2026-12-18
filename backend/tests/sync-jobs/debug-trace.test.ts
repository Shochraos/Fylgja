import { describe, expect, spyOn, test } from 'bun:test';
import type { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeDepot, fakeIng, fakeIngBank, fakeNow, fakePending, privateCanary } from '../../src/banking/fints/fake-ing-bank';
import * as ingConnection from '../../src/banking/fints/ing-connection';
import { createIngTransport, ingFinTsUrl } from '../../src/banking/fints/ing-transport';
import type { FailureReason } from '../../src/banking/fints/types';
import type { RunKind } from '../../src/banking/run-kind';
import type { RunSummary } from '../../src/banking/run-summary';
import { syncWindow } from '../../src/banking/sync-window';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import { PostgresBankCredentials } from '../../src/storage/postgres-bank-credentials';
import { PostgresLoginRuns } from '../../src/storage/postgres-login-runs';
import { type LoginJobDeps, runLoginJob } from '../../src/sync-jobs/login-job';
import { loadLoginStores } from '../../src/sync-jobs/login-stores';
import { newKey, withClient } from '../fixtures/postgres-store';
import { databaseAvailable, withTestDatabase } from '../fixtures/test-database';

const bankCode = '50010517';
const window = { accountKey: fakeIng.accountKey, ...syncWindow(null, accountDay(fakeNow())) };
const prefix = 'debug: ';
const noExchange = 'No messages were exchanged with ING.';
const checkingLine = 'account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=ok national=ok orders=ok';
const exchangeLine = /^#\d+ sent .+ \| reply .+ \| header messageNumber=ok dialog=ok reference=ok$/;
const privateValues = [
  privateCanary,
  fakeIng.userId,
  fakeIng.pin,
  fakeIng.iban,
  fakeIng.accountKey,
  fakeDepot.depotNumber,
  fakePending.description,
];

type Scenario = Parameters<typeof fakeIngBank>[0];
type Wrap = (exchange: FinTSTransport) => FinTSTransport;

interface Bank {
  readonly transport: () => FinTSTransport;
  readonly wire: () => number;
}

interface Tracked {
  readonly account?: boolean;
  readonly depot?: boolean;
  readonly stored?: boolean;
}

interface Debugged {
  readonly loginId: string;
  readonly summary: RunSummary;
  readonly blocks: readonly string[];
  readonly wire: number;
}

interface Jobs {
  readonly sql: SQL;
  readonly runs: PostgresLoginRuns;
  readonly deps: (bank: Bank, overrides?: Partial<LoginJobDeps>) => LoginJobDeps;
  readonly seed: (tracked?: Tracked) => Promise<string>;
  readonly debugRun: (bank: Bank, loginId: string, kind?: RunKind) => Promise<Debugged>;
}

function fixtureBank(scenario: Scenario, wrap?: Wrap): Bank {
  const fixture = fakeIngBank(scenario, 'mt940', window);
  const exchange = wrap ? wrap(fixture.exchange) : fixture.exchange;
  let wire = 0;
  const counted: FinTSTransport = (url, message) => {
    wire += 1;
    return exchange(url, message);
  };
  return { transport: () => counted, wire: () => wire };
}

async function withJobs(run: (jobs: Jobs) => Promise<void>): Promise<void> {
  const key = await newKey();
  await withTestDatabase(async (database) => {
    const db = openDatabase(database);
    try {
      await withClient(database, async (sql) => {
        const runs = new PostgresLoginRuns(db);
        const credentials = new PostgresBankCredentials(db, key);
        const deps = (bank: Bank, overrides: Partial<LoginJobDeps> = {}): LoginJobDeps => ({
          db,
          sessionKey: key,
          credentials,
          runs,
          productId: () => fakeIng.productId,
          transport: bank.transport,
          clock: fakeNow,
          ...overrides,
        });
        const seed = async ({ account = true, depot = false, stored = true }: Tracked = {}) => {
          const id = crypto.randomUUID();
          await sql`insert into bank_logins (id, login_key, bank_code, updated_at) values (${id}, ${id}, ${bankCode}, now())`;
          if (stored) await credentials.save(id, { username: fakeIng.userId, pin: fakeIng.pin }, fakeNow());
          if (account)
            await sql`insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
              values (${fakeIng.accountKey}, ${bankCode}, ${fakeIng.iban}, 'EUR', ${id}, now())`;
          if (depot)
            await sql`insert into depots (depot_key, bank_code, depot_number, login_id, created_at)
              values (${fakeDepot.depotKey}, ${bankCode}, ${fakeDepot.depotNumber}, ${id}, now())`;
          return id;
        };
        const debugRun = async (bank: Bank, loginId: string, kind: RunKind = 'sync'): Promise<Debugged> => {
          const blocks: string[] = [];
          const summary = await runLoginJob(deps(bank, { debug: (block) => blocks.push(block) }), loginId, kind);
          return { loginId, summary, blocks, wire: bank.wire() };
        };
        await run({ sql, runs, deps, seed, debugRun });
      });
    } finally {
      await closeDatabase(db);
    }
  });
}

function headerOf(kind: RunKind, loginId: string, summary: RunSummary): string {
  return `${prefix}${kind} run of bank login ${loginId} ended ${summary.result}${summary.reason === null ? '' : ` (${summary.reason})`}`;
}

function traceOf(run: Debugged, kind: RunKind = 'sync'): readonly string[] {
  expect(run.blocks).toHaveLength(1);
  const block = run.blocks[0] ?? '';
  expect(block.endsWith('\n')).toBe(true);
  const lines = block.slice(0, -1).split('\n');
  expect(lines[0]).toBe(headerOf(kind, run.loginId, run.summary));
  for (const line of lines) expect(line.startsWith(prefix)).toBe(true);
  for (const secret of privateValues) expect(block).not.toContain(secret);
  return lines.slice(1).map((line) => line.slice(prefix.length));
}

const exchangeLines = (lines: readonly string[]) => lines.filter((line) => line.startsWith('#'));

const resized = (reply: string) =>
  reply.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(reply.length).padStart(12, '0')}`);

const failFirst =
  (failure: () => Promise<unknown>): Wrap =>
  (exchange) => {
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

const otherDialog: Wrap = (exchange) => async (url, wire) => {
  const reply = await exchange(url, wire);
  if (!wire.includes('HKSYN:')) return reply;
  const changed = reply.replace(/^(HNHBK:1:3\+\d{12}\+300\+[^+']+\+\d+\+)[^:+']+:/, '$1OTHER-ID:');
  if (changed === reply) throw new Error('fixture reference not found');
  return resized(changed);
};

const editStatement =
  (change: (reply: string) => string, firstPageOnly = true): Wrap =>
  (exchange) =>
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
  (sql: SQL): Wrap =>
  (exchange) =>
  async (url, wire) => {
    const reply = await exchange(url, wire);
    if (wire.includes('PAGE?+2')) await sql.unsafe(terminateHolder);
    return reply;
  };

interface TraceCase {
  readonly scenario: Scenario;
  readonly wrap?: (sql: SQL) => Wrap;
  readonly halted?: boolean;
  readonly reason?: FailureReason | null;
  readonly tail?: readonly (string | RegExp)[];
  readonly exchanges?: number;
  readonly accounts?: number;
  readonly hidden?: readonly string[];
}

const cases: readonly (readonly [string, TraceCase])[] = [
  ['the failed correlation check', { scenario: 'uncorrelated', reason: 'replyUncorrelated', tail: ['failed check: orderReplyReference'] }],
  [
    'a reference to another dialog',
    {
      scenario: 'initial',
      wrap: () => otherDialog,
      reason: 'replyUncorrelated',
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
      wrap: () => failFirst(unreadableBodyError),
      tail: [/^#1 sent HNHBK:1 .+ \| reply \(unreadable body\) \| header unavailable$/],
      exchanges: 1,
    },
  ],
  [
    'a failed transport',
    {
      scenario: 'initial',
      wrap: () => failFirst(async () => new Error(fakeIng.pin)),
      tail: [/^#1 sent HNHBK:1 .+ \| reply \(no usable FinTS reply\) \| header unavailable$/],
      exchanges: 1,
    },
  ],
  ['an undecodable reply', { scenario: 'init-garbage', tail: [/^#\d+ sent HNHBK:1 .+ \| reply \(undecodable\) \| header unavailable$/] }],
  [
    'the account check that failed',
    {
      scenario: 'other-bank',
      reason: 'accountNotSupported',
      tail: ['account type=CheckingAccount typeRule=ok iban=ok currency=EUR bank=mismatch national=ok orders=ok'],
      hidden: ['12345678', '0000000042'],
    },
  ],
  [
    'the account line again when the account changes before an order',
    {
      scenario: 'type-absent-withdrawn',
      reason: 'accountNotSupported',
      tail: ['account type=absent typeRule=unsupported iban=ok currency=EUR bank=ok national=ok orders=missing'],
      accounts: 2,
    },
  ],
  [
    'the MT940 frame position of an unreadable statement',
    {
      scenario: 'malformed',
      reason: 'statementUnreadable',
      tail: ['failed stage: statement mt940Frame', 'mt940 statement=1 line=5 of=12 expected=opening kind=:67: previous=:28C: endings=crlf'],
    },
  ],
  [
    'the MT942 frame position of a damaged pending list',
    {
      scenario: 'pending-frame',
      reason: 'statementUnreadable',
      tail: ['failed stage: statement mt942Frame', 'mt942 statement=1 line=12 of=11 expected=end kind=none previous=:90C: endings=crlf'],
      hidden: ['Pending fixture', 'MT942', '-500', '5,00'],
    },
  ],
  [
    'the failed summary check for an incomplete pending list',
    {
      scenario: 'pending-sum',
      reason: 'pendingIncomplete',
      tail: ['failed check: pendingDebitSum'],
      hidden: ['Pending fixture', 'MT942', '-500', '5,00', '6,00'],
    },
  ],
  [
    'the frame position of a statement line with private text',
    {
      scenario: 'initial',
      wrap: () => editStatement((reply) => reply.replace(':28C:00001/1\r\n', `:28C:00001/1 ${fakeIng.pin} ${fakeIng.iban}\r\n`)),
      reason: 'statementUnreadable',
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
      wrap: () => editStatement((reply) => reply.replace('NMSCNONREF\r\n', `NMSCNONREF/${fakeIng.pin}\r\n`), false),
      reason: 'statementUnreadable',
      tail: ['failed stage: statement mt940Entry'],
    },
  ],
  [
    'no stage when a state failure replaces the unexpected error',
    { scenario: 'malformed', wrap: loseConnection, reason: 'stateWriteFailed' },
  ],
  ['no stage for an amount the reader refuses', { scenario: 'bad-amount' }],
  ['no exchange for a halted login', { scenario: 'initial', halted: true, reason: null, tail: [noExchange], exchanges: 0 }],
];

function expectTail(lines: readonly string[], tail: readonly (string | RegExp)[]): void {
  const end = lines.slice(-tail.length);
  expect(end).toHaveLength(tail.length);
  tail.forEach((expected, index) => {
    if (typeof expected === 'string') expect(end[index]).toBe(expected);
    else expect(end[index]).toMatch(expected);
  });
}

describe.skipIf(!databaseAvailable)('a bank login run with a debug sink', () => {
  test('a sync run with debug prints one block: the header and one line per exchange, labels only', async () => {
    await withJobs(async ({ seed, debugRun }) => {
      const loginId = await seed({ depot: true });
      const run = await debugRun(fixtureBank('depot'), loginId);
      expect(run.summary).toEqual({ result: 'complete', reason: null, approvalRequested: false });
      expect(run.blocks[0]).toStartWith(`${prefix}sync run of bank login ${loginId} ended complete\n`);
      const trace = traceOf(run);
      expect(exchangeLines(trace)).toHaveLength(run.wire);
      expect(trace.some((line) => line.startsWith('#1 sent '))).toBe(true);
      expect(trace.some((line) => line.startsWith('account type='))).toBe(true);
    });
  });

  test('a complete read adds one labelled line per exchange and one account line', async () => {
    await withJobs(async ({ sql, seed, debugRun }) => {
      const run = await debugRun(fixtureBank('initial'), await seed());
      expect(run.summary.result).toBe('complete');
      const trace = traceOf(run);
      const exchanges = exchangeLines(trace);
      expect(exchanges.length).toBe(run.wire);
      expect(exchanges.length).toBeGreaterThan(2);
      for (const line of exchanges) expect(line).toMatch(exchangeLine);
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
      expect(((await sql`select count(*)::int as count from bookings`) as { count: number }[])[0]?.count).toBe(2);
    });
  });

  test.each(cases)('an unfinished read ends with a trace that shows %s, labels only', async (_name, trace) => {
    await withJobs(async ({ sql, deps, seed, debugRun }) => {
      const loginId = await seed();
      if (trace.halted) expect((await runLoginJob(deps(fixtureBank('init-rejected')), loginId, 'sync')).result).toBe('authHalted');
      const run = await debugRun(fixtureBank(trace.scenario, trace.wrap?.(sql)), loginId);
      expect(run.summary.result).not.toBe('complete');
      if (trace.reason !== undefined) expect(run.summary.reason).toBe(trace.reason);
      const lines = traceOf(run);
      if (trace.tail) expectTail(lines, trace.tail);
      const exchanges = exchangeLines(lines);
      expect(exchanges).toHaveLength(trace.exchanges ?? run.wire);
      expect(exchanges).toHaveLength(run.wire);
      expect(lines.includes(noExchange)).toBe(run.wire === 0);
      if (trace.accounts !== undefined) expect(lines.filter((line) => line.startsWith('account '))).toHaveLength(trace.accounts);
      const stages = (trace.tail ?? []).filter((line): line is string => typeof line === 'string' && line.startsWith('failed stage:'));
      expect(lines.filter((line) => line.startsWith('failed stage:'))).toEqual(stages);
      expect(lines.filter((line) => line.startsWith('failed check:')).length).toBeLessThanOrEqual(1);
      expect(lines.filter((line) => line.includes('header unavailable')).length).toBeLessThanOrEqual(1);
      for (const secret of trace.hidden ?? []) expect(run.blocks[0]).not.toContain(secret);
    });
  });

  test('a depot trace names the MT535 frame of a rejected answer once, and nothing after a complete one', async () => {
    await withJobs(async ({ seed, debugRun }) => {
      const loginId = await seed({ account: false, depot: true });
      const frameLine = 'mt535 line=39 of=38 expected=end kind=none previous=:16S: endings=crlf';
      const rejected = await debugRun(fixtureBank('depot-frame'), loginId);
      expect(rejected.summary.reason).toBe('depotInvalid');
      const lines = traceOf(rejected);
      expect(lines.filter((line) => line.startsWith('mt535 '))).toEqual([frameLine]);
      expect(lines.at(-1)).toBe(frameLine);
      expect(lines.some((line) => line.startsWith('failed stage:'))).toBe(false);
      expect(exchangeLines(lines).length).toBe(rejected.wire);
      const complete = await debugRun(fixtureBank('depot'), loginId);
      expect(complete.summary.result).toBe('complete');
      const completeLines = traceOf(complete);
      expect(completeLines.some((line) => line.startsWith('mt535 '))).toBe(false);
      expect(exchangeLines(completeLines).length).toBe(complete.wire);
    });
  });

  test('a run whose job throws after connecting keeps its stage lines', async () => {
    await withJobs(async ({ deps, seed }) => {
      const lostAfterRead: typeof loadLoginStores = async (...args) => {
        const stores = await loadLoginStores(...args);
        if (stores === undefined) return stores;
        const real = stores.bankStore;
        const withLogin: typeof real.withLogin = async (loginKey, op) => {
          await real.withLogin(loginKey, op);
          throw new Error(fakeIng.pin);
        };
        const bankStore = new Proxy(real, {
          get: (target, property) => {
            if (property === 'withLogin') return withLogin;
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return { ...stores, bankStore };
      };
      const loginId = await seed();
      const blocks: string[] = [];
      const bank = fixtureBank('malformed');
      const summary = await runLoginJob(deps(bank, { loadStores: lostAfterRead, debug: (block) => blocks.push(block) }), loginId, 'sync');
      expect(summary).toEqual({ result: 'failed', reason: 'unexpectedError', approvalRequested: false });
      const lines = traceOf({ loginId, summary, blocks, wire: bank.wire() });
      expect(lines.filter((line) => line.startsWith('failed stage:'))).toEqual(['failed stage: statement mt940Frame']);
      expect(lines).toContain('mt940 statement=1 line=5 of=12 expected=opening kind=:67: previous=:28C: endings=crlf');
      expect(exchangeLines(lines)).toHaveLength(bank.wire());
    });
  });

  test('a listing run with debug prints its block', async () => {
    await withJobs(async ({ seed, debugRun }) => {
      const run = await debugRun(fixtureBank('several-accounts'), await seed({ account: false }), 'listing');
      expect(run.summary.result).toBe('complete');
      expect(run.blocks[0]).toStartWith(`${prefix}listing run of bank login ${run.loginId} ended complete\n`);
      expect(exchangeLines(traceOf(run, 'listing'))).toHaveLength(run.wire);
    });
  });

  test('a run that ends before connecting prints only the header', async () => {
    await withJobs(async ({ seed, debugRun }) => {
      const run = await debugRun(fixtureBank('initial'), await seed({ stored: false }));
      expect(run.blocks).toEqual([`${prefix}sync run of bank login ${run.loginId} ended credentialsMissing\n`]);
      expect(run.wire).toBe(0);
    });
  });

  test('writes the block after recording the run, also when recording fails, and a throwing sink changes nothing', async () => {
    await withJobs(async ({ sql, runs, deps, seed }) => {
      const loginId = await seed();
      const order: string[] = [];
      const recorded = {
        start: runs.start.bind(runs),
        recordDepot: runs.recordDepot.bind(runs),
        replaceListing: runs.replaceListing.bind(runs),
        finish: async (...args: Parameters<PostgresLoginRuns['finish']>) => {
          order.push('finish');
          return runs.finish(...args);
        },
      };
      const throwing = (block: string) => {
        order.push(`debug:${block.split('\n').length}`);
        throw new Error(fakeIng.pin);
      };
      const summary = await runLoginJob(deps(fixtureBank('initial'), { runs: recorded, debug: throwing }), loginId, 'sync');
      expect(summary).toEqual({ result: 'complete', reason: null, approvalRequested: false });
      expect(order).toHaveLength(2);
      expect(order[0]).toBe('finish');
      expect(order[1]).toStartWith('debug:');
      const [row] =
        (await sql`select last_run_result, last_run_finished_at is not null as finished from bank_logins where id = ${loginId}`) as {
          last_run_result: string;
          finished: boolean;
        }[];
      expect(row).toEqual({ last_run_result: 'complete', finished: true });
      const otherId = await seed({ account: false });
      const blocks: string[] = [];
      const failing = { ...recorded, finish: () => Promise.reject(new Error('finish failed')) };
      const failed = await runLoginJob(
        deps(fixtureBank('initial'), { runs: failing, debug: (block) => blocks.push(block) }),
        otherId,
        'sync',
      );
      expect(blocks).toEqual([`${headerOf('sync', otherId, failed)}\n${prefix}${noExchange}\n`]);
    });
  });

  test('without debug nothing is collected or printed, and the outcome equals the debug run', async () => {
    await withJobs(async ({ deps, seed, debugRun }) => {
      const connections = spyOn(ingConnection, 'createIngConnection');
      const written: string[] = [];
      const stdout = spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        written.push(String(chunk));
        return true;
      });
      const loginId = await seed();
      let plain: RunSummary;
      let traced: Debugged;
      let diagnostics: string[];
      try {
        plain = await runLoginJob(deps(fixtureBank('malformed')), loginId, 'sync');
        traced = await debugRun(fixtureBank('malformed'), loginId);
        diagnostics = connections.mock.calls.map((call) => typeof call[3]);
      } finally {
        stdout.mockRestore();
        connections.mockRestore();
      }
      expect(diagnostics).toEqual(['undefined', 'function']);
      expect(written).toEqual([]);
      expect(plain.reason).toBe('statementUnreadable');
      expect(traced.summary).toEqual(plain);
      expect(traced.blocks).toHaveLength(1);
    });
  });
});
