import { describe, expect, test } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { fakeDepot, fakeExtraAccounts, fakeIng } from '../../src/banking/fints/fake-ing-bank';
import { FakeTerminal } from '../fixtures/fake-terminal';
import {
  accountEnv,
  authHint,
  depotEnv,
  type Env,
  importFileText,
  listEnv,
  noAccountsEnv,
  promptLines,
  readArgs,
  recoveryHint,
  rejectInserts,
  savedLine,
  unfinishedDepot,
  unfinishedRead,
  useLiveCheck,
} from '../fixtures/live-check-run';
import { databaseAvailable } from '../fixtures/test-database';

const live = useLiveCheck('perTest');

const resetLine = 'Authentication reset. The next read logs in again.';
const discardedLine = 'Authentication reset and the saved FinTS session discarded. The next read logs in again.';
const recoveredLine = 'Recovered. Authentication is halted; run reset-auth before the next read.';
const busyLines = ['busy', 'Another live check is using this login.'];
const sessionUnreadableHint =
  'The saved FinTS session could not be decrypted. If the previous FINANCE_TRACKER_SESSION_KEY cannot be restored, run reset-auth, then try again.';
const sessionFormatUnknownHint =
  'The saved FinTS session was written by a newer version of this app or is damaged. Update the app; if it is already current, run reset-auth --discard-session. Nothing was changed.';
const stateUnreadableHint = 'The saved sync state could not be read. If this repeats, restore the database from your latest backup.';
const accountKeyMismatchHint =
  'The saved account does not match FINANCE_TRACKER_ACCOUNTS, or FINANCE_TRACKER_ACCOUNT_KEY with FINANCE_TRACKER_IBAN.';
const notReset = 'Authentication was not reset. Note the reason above.';
const completeLine = (accountKey: string, added: number) =>
  `${accountKey}: complete: 2 bookings from 2026-01-01 to 2026-01-31, ${added} new, 1 pending.`;
const threeAccounts = [fakeIng, fakeExtraAccounts.listed, fakeExtraAccounts.discovered];
const threeEnv = listEnv(threeAccounts);
const depotLine = `${fakeDepot.depotKey}: complete: 2 holdings on 2026-01-31.`;
const missingDepot = { depotKey: 'missing-depot-fixture', depotNumber: '99' };
const depotSaveFailed = 'Saving that depot failed. Nothing was saved for it.';
const depotKeyMismatchHint =
  'The saved depot does not match FINANCE_TRACKER_DEPOTS. Keep each depot name with the depot number it was first saved with.';

const resized = (reply: string) =>
  reply.replace(/^(HNHBK:1:3\+)\d{12}/, (_match, head: string) => `${head}${String(reply.length).padStart(12, '0')}`);

const refuseFirstContinuation = (exchange: FinTSTransport): FinTSTransport => {
  let refused = false;
  return async (url, wire) => {
    const reply = await exchange(url, wire);
    if (refused || !wire.includes('PAGE?+2')) return reply;
    refused = true;
    const changed = reply.replace(/HIRMS:3:2:(\d+)\+0020::Executed'HIKAZ:[\s\S]*'HNHBS:5:1/, "HIRMS:3:2:$1+9942::Refused'HNHBS:4:1");
    if (changed === reply) throw new Error('fixture continuation not found');
    return resized(changed);
  };
};

async function loginRow(): Promise<unknown> {
  return live.withSql((sql) => sql`select auth_halted as halted, run_started_at is not null as journal from bank_logins`);
}

function ciphertext(): Promise<string | null> {
  return live
    .withSql((sql) => sql`select session_ciphertext from bank_logins`)
    .then((rows: { session_ciphertext: Uint8Array | null }[]) =>
      rows[0]?.session_ciphertext ? Buffer.from(rows[0].session_ciphertext).toString('hex') : null,
    );
}

async function savedCounts(): Promise<{ bookings: number; checkpoints: number }> {
  return { bookings: await live.count('bookings'), checkpoints: await live.count('sync_state', 'through is not null') };
}

async function depotCounts(): Promise<{ statements: number; holdings: number }> {
  return { statements: await live.count('depot_statements'), holdings: await live.count('depot_holdings') };
}

describe.skipIf(!databaseAvailable)('read', () => {
  test('reads every configured account with one login, saves each and prints counts only', async () => {
    const list = ` ${fakeIng.accountKey} = ${fakeIng.iban}, ${fakeExtraAccounts.listed.accountKey}=${fakeExtraAccounts.listed.iban} ,${fakeExtraAccounts.discovered.accountKey}=${fakeExtraAccounts.discovered.iban}`;
    const env = { ...noAccountsEnv, FINANCE_TRACKER_ACCOUNTS: list };
    const first = await live.run('several-accounts', { env });
    expect(first.code).toBe(0);
    expect(first.out).toEqual([
      completeLine(fakeIng.accountKey, 2),
      completeLine(fakeExtraAccounts.listed.accountKey, 2),
      completeLine(fakeExtraAccounts.discovered.accountKey, 2),
      savedLine,
    ]);
    expect(first.err).toEqual(promptLines);
    expect(first.counts.factory).toBe(1);
    expect(first.seen.filter((segment) => segment === 'HKSYN')).toHaveLength(1);
    expect(first.seen.filter((segment) => segment === 'HKSPA')).toHaveLength(1);
    expect(first.terminal.rawModes).toEqual([true, false, true, false]);
    expect(first.terminal.listenerCount).toBe(0);
    expect(await savedCounts()).toEqual({ bookings: 6, checkpoints: 3 });
    expect(await live.count('pending_bookings')).toBe(3);

    const again = await live.run('several-accounts', { env });
    expect(again.code).toBe(0);
    expect(again.out).toEqual([
      completeLine(fakeIng.accountKey, 0),
      completeLine(fakeExtraAccounts.listed.accountKey, 0),
      completeLine(fakeExtraAccounts.discovered.accountKey, 0),
      savedLine,
    ]);
    expect(again.seen).not.toContain('HKSYN');
    expect(await savedCounts()).toEqual({ bookings: 6, checkpoints: 3 });
  });

  test('a refused login halts the login, and nothing contacts ING again until reset-auth', async () => {
    const env = listEnv([fakeIng, fakeExtraAccounts.listed]);
    const refused = await live.run('several-accounts', { env, wrap: refuseFirstContinuation });
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual([
      `${fakeIng.accountKey}: authHalted (loginRejected)`,
      authHint,
      `${fakeExtraAccounts.listed.accountKey}: not read`,
    ]);
    expect(await loginRow()).toEqual([{ halted: true, journal: false }]);
    expect(await savedCounts()).toEqual({ bookings: 0, checkpoints: 0 });

    for (const args of [readArgs, ['accounts'], ['depot']]) {
      const halted = await live.run('several-accounts', { env: { ...env, ...depotEnv }, args });
      expect({ code: halted.code, out: halted.out, wire: halted.counts.wire }).toEqual({ code: 1, out: ['authHalted', authHint], wire: 0 });
    }

    const reset = await live.run('several-accounts', { env, args: ['reset-auth'] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual([resetLine]);
    expect(reset.err).toEqual([]);
    expect(reset.counts.factory).toBe(0);
    expect(reset.terminal.rawModes).toEqual([]);
    expect(await loginRow()).toEqual([{ halted: false, journal: false }]);
    expect((await live.run('several-accounts', { env })).code).toBe(0);
  });

  test.each([
    [
      'an approval request',
      'challenge',
      undefined,
      ['actionRequired (approvalRequired)', 'ING asked for approval. Nothing was submitted. Stop here.'],
    ],
    ['a broken connection', 'interrupted', undefined, ['incomplete (transportFailed)', unfinishedRead]],
    ['a blank login', 'initial', new FakeTerminal([' \r', ' \r']), ['failed (invalidProfile)', unfinishedRead]],
  ] as const)('%s ends the read with its reason and saves nothing', async (_name, scenario, terminal, lines) => {
    const result = await live.run(scenario, terminal ? { terminal } : {});
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`${fakeIng.accountKey}: ${lines[0]}`, lines[1]]);
    if (terminal) expect(result.counts.wire).toBe(0);
    expect(await savedCounts()).toEqual({ bookings: 0, checkpoints: 0 });
  });

  test('a save the database refuses moves no checkpoint, and the next read starts over', async () => {
    await live.withSql((sql) => sql.unsafe(rejectInserts('bookings')));
    const result = await live.run('initial');
    expect(result.code).toBe(1);
    expect(result.out).toEqual([
      `${fakeIng.accountKey}: deliveryFailed (deliveryFailed)`,
      'Saving bookings failed. Nothing was saved and the checkpoint did not move.',
    ]);
    expect(await savedCounts()).toEqual({ bookings: 0, checkpoints: 0 });
    await live.withSql((sql) => sql.unsafe('drop trigger test_reject_bookings on bookings'));
    const next = await live.run('initial');
    expect(next.out).toEqual([completeLine(fakeIng.accountKey, 2), savedLine]);
    expect(await savedCounts()).toEqual({ bookings: 2, checkpoints: 1 });
  });

  test('read and listing answer busy without contacting ING while another run holds the login', async () => {
    const held = await live.withStore((store) =>
      store.withAccount(fakeIng.accountKey, null, async () => [
        await live.run('initial'),
        await live.run('initial', { args: ['accounts'] }),
      ]),
    );
    if ('kind' in held) throw new Error('lock not acquired');
    for (const result of held) {
      expect({ code: result.code, out: result.out, wire: result.counts.wire }).toEqual({ code: 1, out: busyLines, wire: 0 });
    }
  });
});

describe.skipIf(!databaseAvailable)('reset-auth', () => {
  test('after a session key change, read and import refuse until reset-auth, which keeps the bookings and drops only the unreadable session', async () => {
    expect((await live.run('initial')).code).toBe(0);
    const env = { FINANCE_TRACKER_SESSION_KEY: 'another fixture session passphrase' };
    const refused = await live.run('initial', { env });
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual(['failed (sessionUnreadable)', unfinishedRead, sessionUnreadableHint]);
    expect(refused.counts.wire).toBe(0);
    const file = await live.writeFile(importFileText());
    const imported = await live.run('initial', { env, args: ['import', `--file=${file}`] });
    expect(imported.code).toBe(1);
    expect(imported.out).toEqual([
      'failed (sessionUnreadable)',
      'The import did not finish. Note the reason above.',
      sessionUnreadableHint,
    ]);
    const reset = await live.run('initial', { env, args: ['reset-auth'] });
    expect(reset.code).toBe(0);
    expect(reset.out).toEqual([resetLine]);
    expect(await savedCounts()).toEqual({ bookings: 2, checkpoints: 1 });
    const again = await live.run('initial', { env });
    expect(again.code).toBe(0);
    expect(again.out).toEqual([completeLine(fakeIng.accountKey, 0), savedLine]);
    expect(again.counts.wire).toBeGreaterThan(0);
    const session = await ciphertext();
    expect(session).not.toBeNull();
    expect((await live.run('initial', { env, args: ['reset-auth'] })).code).toBe(0);
    expect(await ciphertext()).toBe(session);
  });

  test('a session of an unknown format refuses read and reset-auth until reset-auth --discard-session, which keeps the bookings', async () => {
    expect((await live.run('initial')).code).toBe(0);
    await live.withSql((sql) => sql`update bank_logins set session_ciphertext = set_byte(session_ciphertext, 0, 2)`);
    const before = await ciphertext();
    const reset = await live.run('initial', { args: ['reset-auth'] });
    expect(reset.code).toBe(1);
    expect(reset.out).toEqual(['failed (sessionFormatUnknown)', notReset, sessionFormatUnknownHint]);
    const read = await live.run('initial');
    expect(read.code).toBe(1);
    expect(read.out).toEqual(['failed (sessionFormatUnknown)', unfinishedRead, sessionFormatUnknownHint]);
    expect(read.counts.wire).toBe(0);
    expect(await ciphertext()).toBe(before);

    const discarded = await live.run('initial', { args: ['reset-auth', '--discard-session'] });
    expect(discarded.code).toBe(0);
    expect(discarded.out).toEqual([discardedLine]);
    expect(discarded.err).toEqual([]);
    expect(discarded.counts).toEqual({ factory: 0, wire: 0 });
    expect(await ciphertext()).toBeNull();
    expect(await savedCounts()).toEqual({ bookings: 2, checkpoints: 1 });
    const again = await live.run('initial');
    expect(again.code).toBe(0);
    expect(again.out).toEqual([completeLine(fakeIng.accountKey, 0), savedLine]);
  });

  test('an unreadable saved state refuses read and reset-auth with the restore hint', async () => {
    expect((await live.run('initial')).code).toBe(0);
    await live.withSql((sql) => sql`update balance_snapshots set currency = 'eur'`);
    const read = await live.run('initial');
    expect(read.code).toBe(1);
    expect(read.out).toEqual([`${fakeIng.accountKey}: failed (stateUnreadable)`, unfinishedRead, stateUnreadableHint]);
    expect(read.counts.wire).toBe(0);
    const reset = await live.run('initial', { args: ['reset-auth', '--discard-session'] });
    expect(reset.code).toBe(1);
    expect(reset.out).toEqual(['failed (stateUnreadable)', notReset, stateUnreadableHint]);
  });

  test('a saved account that does not match the configured IBAN refuses read, reset-auth and recover without contacting ING', async () => {
    expect((await live.run('initial')).code).toBe(0);
    const renamed: Env = listEnv([{ accountKey: 'ing-main-fixture', iban: fakeIng.iban }]);
    const read = await live.run('initial', { env: renamed });
    expect(read.code).toBe(1);
    expect(read.out).toEqual(['failed (accountKeyMismatch)', unfinishedRead, accountKeyMismatchHint]);
    expect(read.counts.wire).toBe(0);
    expect(await live.withSql((sql) => sql`select account_key from accounts`)).toEqual([{ account_key: fakeIng.accountKey }]);
    expect(await live.count('sync_runs')).toBe(1);
    expect(await live.count('bookings')).toBe(2);

    await live.withSql((sql) => sql`update accounts set iban = 'DE89370400440532013000'`);
    for (const [args, line] of [
      [['reset-auth'], notReset],
      [['recover'], 'Recovery did not finish. Note the reason above.'],
      [readArgs, unfinishedRead],
    ] as const) {
      const result = await live.run('initial', { args });
      expect(result.code).toBe(1);
      expect(result.out).toEqual(['failed (accountKeyMismatch)', line, accountKeyMismatchHint]);
      expect(result.counts).toEqual({ factory: args === readArgs ? 1 : 0, wire: 0 });
    }
  });
});

describe.skipIf(!databaseAvailable)('recover', () => {
  test('an interrupted run blocks read, listing and import until recover, which halts the login', async () => {
    const clean = await live.run('several-accounts', { env: threeEnv, args: ['recover'] });
    expect({ code: clean.code, out: clean.out, err: clean.err, counts: clean.counts }).toEqual({
      code: 0,
      out: ['Nothing to recover.'],
      err: [],
      counts: { factory: 0, wire: 0 },
    });
    await live.interruptRun(fakeExtraAccounts.discovered.accountKey, threeAccounts);
    const file = await live.writeFile(importFileText());
    for (const args of [readArgs, ['accounts'], ['import', `--file=${file}`]]) {
      const blocked = await live.run('several-accounts', { env: threeEnv, args });
      expect({ code: blocked.code, out: blocked.out, wire: blocked.counts.wire }).toEqual({
        code: 1,
        out: ['recoveryRequired (interruptedRun)', recoveryHint],
        wire: 0,
      });
    }
    expect(await live.count('bookings')).toBe(0);
    const recovered = await live.run('several-accounts', { env: threeEnv, args: ['recover'] });
    expect(recovered.code).toBe(0);
    expect(recovered.out).toEqual([recoveredLine]);
    expect(recovered.counts.factory).toBe(0);
    const halted = await live.run('several-accounts', { env: threeEnv });
    expect(halted.out).toEqual(['authHalted', authHint]);
    expect(halted.counts.wire).toBe(0);
  });
});

describe.skipIf(!databaseAvailable)('accounts', () => {
  const listed = (giro: string, extraA: string, extraB: string, depot: string) => [
    'account 1: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=no',
    `account 2: type=CheckingAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=${giro}`,
    `account 3: type=SavingsAccount currency=EUR iban=listed statements=yes balance=yes depot=no supported=yes configured=${extraA}`,
    `account 4: type=SavingsAccount currency=EUR iban=sepa statements=yes balance=yes depot=no supported=yes configured=${extraB}`,
    `account 5: type=SecuritiesAccount currency=EUR iban=absent statements=no balance=no depot=yes supported=no configured=${depot}`,
    'Saved the FinTS session.',
  ];

  test('lists every account of the login with labels only, marks the configured ones and saves the session', async () => {
    const configured = await live.run('several-accounts', { env: { ...threeEnv, ...depotEnv }, args: ['accounts'] });
    expect(configured.code).toBe(0);
    expect(configured.out).toEqual(
      listed(fakeIng.accountKey, fakeExtraAccounts.listed.accountKey, fakeExtraAccounts.discovered.accountKey, fakeDepot.depotKey),
    );
    expect(configured.out.join('\n')).not.toContain(fakeDepot.depotNumber);
    expect(configured.err).toEqual(promptLines);
    expect(configured.seen.filter((segment) => segment === 'HKSPA')).toHaveLength(1);
    expect(await live.count('bookings')).toBe(0);
    expect(
      await live.withSql(
        (sql) =>
          sql`select session_ciphertext is not null as session, auth_halted as halted, run_started_at is not null as journal from bank_logins`,
      ),
    ).toEqual([{ session: true, halted: false, journal: false }]);

    const bare = await live.run('several-accounts', { env: noAccountsEnv, args: ['accounts'] });
    expect(bare.code).toBe(0);
    expect(bare.out).toEqual(listed('no', 'no', 'no', 'no'));
    const read = await live.run('several-accounts', { env: threeEnv });
    expect(read.code).toBe(0);
    expect(read.seen).not.toContain('HKSYN');
  });

  test('a failed listing closes the journal and keeps the login usable', async () => {
    const failing = (): FinTSTransport => async () => {
      throw new Error(fakeIng.pin);
    };
    const result = await live.run('initial', { args: ['accounts'], wrap: failing });
    expect(result.code).toBe(1);
    expect(result.out).toEqual(['failed (transportFailed)', 'The listing did not finish. Note the reason above.']);
    expect(result.counts.wire).toBe(1);
    expect(await loginRow()).toEqual([{ halted: false, journal: false }]);
    const read = await live.run('initial');
    expect(read.code).toBe(0);
    expect(read.out[0]).toBe(completeLine(fakeIng.accountKey, 2));
  });
});

describe.skipIf(!databaseAvailable)('depot', () => {
  test('reads every configured depot next to the accounts, saves the complete ones and prints holding counts only', async () => {
    const env = {
      ...accountEnv,
      FINANCE_TRACKER_DEPOTS: `${missingDepot.depotKey}=${missingDepot.depotNumber},${depotEnv.FINANCE_TRACKER_DEPOTS}`,
    };
    const first = await live.run('depot', { env, args: ['depot'] });
    expect(first.code).toBe(1);
    expect(first.out).toEqual([`${missingDepot.depotKey}: failed (accountNotFound)`, unfinishedDepot, depotLine, savedLine]);
    expect(first.err).toEqual(promptLines);
    expect(first.counts.factory).toBe(1);
    expect(first.terminal.listenerCount).toBe(0);
    expect(first.out.join('\n')).not.toContain(missingDepot.depotNumber.padStart(10, '0'));
    expect(await depotCounts()).toEqual({ statements: 1, holdings: 2 });
    const second = await live.run('depot', { env: depotEnv, args: ['depot'] });
    expect(second.code).toBe(0);
    expect(second.out).toEqual([depotLine, savedLine]);
    expect(await depotCounts()).toEqual({ statements: 2, holdings: 4 });
  });

  test.each([
    ['an incomplete answer', 'depot-total', depotEnv, [`${fakeDepot.depotKey}: incomplete (depotIncomplete)`, unfinishedDepot]],
    [
      'an approval request',
      'depot-tan',
      { FINANCE_TRACKER_DEPOTS: `${depotEnv.FINANCE_TRACKER_DEPOTS},${missingDepot.depotKey}=${missingDepot.depotNumber}` },
      [
        `${fakeDepot.depotKey}: actionRequired (approvalRequired)`,
        'ING asked for approval. Nothing was submitted. Stop here.',
        `${missingDepot.depotKey}: not read`,
      ],
    ],
    ['a refused login', 'init-rejected', depotEnv, [`${fakeDepot.depotKey}: authHalted (initializationRefused)`, authHint]],
  ] as const)('%s ends the depot read and saves nothing', async (_name, scenario, env, lines) => {
    const result = await live.run(scenario, { env, args: ['depot'] });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([...lines]);
    expect(await depotCounts()).toEqual({ statements: 0, holdings: 0 });
  });

  test('a save the database refuses, or a depot number changed since the first save, saves nothing for that depot', async () => {
    await live.withSql((sql) => sql.unsafe(rejectInserts('depot_statements')));
    const refused = await live.run('depot', { env: depotEnv, args: ['depot'] });
    expect(refused.code).toBe(1);
    expect(refused.out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (deliveryFailed)`, depotSaveFailed]);
    expect(await depotCounts()).toEqual({ statements: 0, holdings: 0 });
    await live.withSql((sql) => sql.unsafe('drop trigger test_reject_depot_statements on depot_statements'));

    expect((await live.run('depot', { env: depotEnv, args: ['depot'] })).code).toBe(0);
    await live.withSql((sql) => sql`update depots set depot_number = '46'`);
    const mismatch = await live.run('depot', { env: depotEnv, args: ['depot'] });
    expect(mismatch.code).toBe(1);
    expect(mismatch.out).toEqual([`${fakeDepot.depotKey}: deliveryFailed (accountKeyMismatch)`, depotSaveFailed, depotKeyMismatchHint]);
    expect(await depotCounts()).toEqual({ statements: 1, holdings: 2 });
  });
});
