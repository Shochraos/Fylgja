import { describe, expect, test } from 'bun:test';
import type { AccountState, AccountStore } from '../src/banking/account-store';
import { fakeIng, fakeIngBank, fakeNow, fakeWindow } from '../src/banking/fints/fake-ing-bank';
import { createIngReader, ingBankCode, ingCurrency } from '../src/banking/fints/ing-reader';
import type { ReadAccount } from '../src/banking/fints/types';
import { syncAccount } from '../src/banking/sync';
import { closeDatabase, openDatabase } from '../src/storage/database';
import { PostgresAccountStore } from '../src/storage/postgres-account-store';
import { parseSessionKey } from '../src/storage/session-cipher';
import { MemoryAccountStore } from './fixtures/memory-account-store';
import { expectSafeDiagnostic } from './fixtures/reason-privacy';
import { databaseAvailable, withTestDatabase } from './fixtures/test-database';

const account = { accountKey: fakeIng.accountKey, bankCode: ingBankCode, iban: fakeIng.iban, currency: ingCurrency };
type WithStore = <R>(key: string, run: (store: AccountStore) => Promise<R>) => Promise<R>;

function bankReader(sessions: (string | undefined)[]): ReadAccount {
  const read = createIngReader(fakeIng, fakeIngBank('initial').exchange, fakeNow);
  return (request, session) => {
    sessions.push(session);
    return read(request, session);
  };
}

async function savedState(store: AccountStore): Promise<AccountState> {
  const state = await store.withAccount(fakeIng.accountKey, null, async ({ state }) => state);
  if ('kind' in state) throw new Error(`state unavailable: ${state.kind}`);
  return state;
}

async function lostKeyScenario(withStore: WithStore) {
  const first = await withStore('first', (store) => syncAccount(store, fakeWindow, bankReader([])));
  expect(first).toMatchObject({ kind: 'complete', added: 2 });
  const before = await withStore('first', savedState);
  expect(before.session).not.toBeNull();

  const refused: (string | undefined)[] = [];
  const unreadable = await withStore('second', (store) => syncAccount(store, fakeWindow, bankReader(refused)));
  expectSafeDiagnostic(unreadable).toEqual({ kind: 'failed', reason: 'sessionUnreadable' });
  expect(refused).toEqual([]);

  expect(await withStore('second', (store) => store.resetAuth(fakeIng.accountKey))).toEqual({ kind: 'reset' });
  expect(await withStore('second', savedState)).toEqual({ ...before, authHalted: false, session: null });

  const sessions: (string | undefined)[] = [];
  const again = await withStore('second', (store) => syncAccount(store, fakeWindow, bankReader(sessions)));
  expect(again).toMatchObject({ kind: 'complete', added: 0 });
  expect(sessions).toEqual([undefined]);
  const after = await withStore('second', savedState);
  expect(after.committed).toEqual(before.committed);
  expect(after.session).not.toBeNull();
  expect(await withStore('second', (store) => store.resetAuth(fakeIng.accountKey))).toEqual({ kind: 'reset' });
  expect((await withStore('second', savedState)).session).toBe(after.session);
}

describe('a lost session key', () => {
  test('memory store: resetAuth discards the unreadable session and keeps bookings and checkpoint', async () => {
    const data = new MemoryAccountStore(account).data;
    await lostKeyScenario((key, run) => run(new MemoryAccountStore(account, data, key)));
  });

  test.skipIf(!databaseAvailable)(
    'postgres store: resetAuth discards the unreadable session and keeps bookings and checkpoint',
    async () => {
      const keys = new Map<string, CryptoKey>();
      for (const name of ['first', 'second']) {
        const key = await parseSessionKey(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64'));
        if (!key) throw new Error('fixture key invalid');
        keys.set(name, key);
      }
      await withTestDatabase(async (url) => {
        await lostKeyScenario(async (name, run) => {
          const key = keys.get(name);
          if (!key) throw new Error('unknown key');
          const db = openDatabase(url);
          try {
            return await run(new PostgresAccountStore(db, key, account));
          } finally {
            await closeDatabase(db);
          }
        });
      });
    },
  );
});
