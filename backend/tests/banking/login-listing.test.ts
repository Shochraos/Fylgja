import { expect, test } from 'bun:test';
import type { LoginState, LoginStore } from '../../src/banking/account-store';
import { ValidationError } from '../../src/banking/fints/checks';
import { type ListAnswer, type LoginLister, listLogin } from '../../src/banking/login-listing';
import { MemoryAccountStore } from '../fixtures/memory-account-store';

const loginKey = '50010517';
const oldSession = 'fixture-old-session';
const newSession = 'fixture-new-session';
const listed: ListAnswer<string> = { kind: 'listed', session: newSession, accounts: ['first', 'second'] };

interface Recorder {
  readonly store: LoginStore;
  readonly calls: string[];
}

function describeState({ authHalted, session }: LoginState): string {
  return `{${authHalted},${session}}`;
}

function recorded(store: MemoryAccountStore, failJournal = false): Recorder {
  const calls: string[] = [];
  const wrapped: LoginStore = {
    withLogin: (key, op) => {
      calls.push(`withLogin ${key}`);
      return store.withLogin(key, (tx) =>
        op({
          state: tx.state,
          interrupted: tx.interrupted,
          openJournal: async () => {
            calls.push('openJournal');
            if (failJournal) throw new ValidationError('stateWriteFailed');
            await tx.openJournal();
          },
          commit: (next) => {
            calls.push(`commit ${describeState(next)}`);
            return tx.commit(next);
          },
          saveSession: (session) => {
            calls.push('saveSession');
            return tx.saveSession(session);
          },
        }),
      );
    },
    resetAuth: (key, options) => store.resetAuth(key, options),
    recoverInterruptedRun: (key, acknowledgement) => store.recoverInterruptedRun(key, acknowledgement),
  };
  return { store: wrapped, calls };
}

function lister(answer: ListAnswer<string>, calls: string[]): LoginLister<string> {
  return {
    listAccounts: async (previousSession) => {
      calls.push(`listAccounts ${previousSession ?? 'none'}`);
      return answer;
    },
  };
}

function memoryStore(session: string | null = oldSession): MemoryAccountStore {
  const store = new MemoryAccountStore([], undefined, undefined, loginKey);
  store.login.session = session;
  store.login.sessionKey = session === null ? null : 'memory-session-key';
  return store;
}

function loginRow(store: MemoryAccountStore) {
  const { authHalted, session, journalOpen } = store.login;
  return { authHalted, session, journalOpen };
}

test('an interrupted login opens no journal, lists nothing and commits nothing', async () => {
  const store = memoryStore();
  store.login.journalOpen = true;
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(result).toEqual({ kind: 'recoveryRequired', reason: 'interruptedRun' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
  expect(loginRow(store)).toEqual({ authHalted: false, session: oldSession, journalOpen: true });
});

test('a halted login opens no journal, lists nothing and commits nothing', async () => {
  const store = memoryStore();
  store.login.authHalted = true;
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(result).toEqual({ kind: 'authHalted' });
  expect(calls).toEqual([`withLogin ${loginKey}`]);
  expect(loginRow(store)).toEqual({ authHalted: true, session: oldSession, journalOpen: false });
});

test('opens the journal before listing and commits the new session once', async () => {
  const store = memoryStore();
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(result).toEqual({ kind: 'listed', accounts: ['first', 'second'] });
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', `listAccounts ${oldSession}`, `commit {false,${newSession}}`]);
  expect(loginRow(store)).toEqual({ authHalted: false, session: newSession, journalOpen: false });
});

test('lists without a session when none is saved', async () => {
  const store = memoryStore(null);
  const { store: wrapped, calls } = recorded(store);
  await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(calls).toContain('listAccounts none');
});

test('a refused login commits the halt with the loaded session once', async () => {
  const store = memoryStore();
  const { store: wrapped, calls } = recorded(store);
  const refused: ListAnswer<string> = { kind: 'failed', authRejected: true, reason: 'loginRejected' };
  const result = await listLogin(wrapped, loginKey, lister(refused, calls));
  expect(result).toEqual({ kind: 'authHalted', reason: 'loginRejected' });
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', `listAccounts ${oldSession}`, `commit {true,${oldSession}}`]);
  expect(loginRow(store)).toEqual({ authHalted: true, session: oldSession, journalOpen: false });
});

test.each([
  [
    { kind: 'actionRequired', reason: 'approvalRequired' },
    { kind: 'actionRequired', reason: 'approvalRequired' },
  ],
  [
    { kind: 'failed', authRejected: false, reason: 'transportFailed' },
    { kind: 'failed', reason: 'transportFailed' },
  ],
] as const)('%p commits the loaded state unchanged once and closes the journal', async (answer, expected) => {
  const store = memoryStore();
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, loginKey, lister(answer, calls));
  expect(result).toEqual(expected);
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', `listAccounts ${oldSession}`, `commit {false,${oldSession}}`]);
  expect(loginRow(store)).toEqual({ authHalted: false, session: oldSession, journalOpen: false });
});

test('a failing journal stops before the listing', async () => {
  const store = memoryStore();
  const { store: wrapped, calls } = recorded(store, true);
  const result = await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal']);
  expect(loginRow(store)).toEqual({ authHalted: false, session: oldSession, journalOpen: false });
});

test('a failing commit reports stateWriteFailed and leaves the journal open for recovery', async () => {
  const store = memoryStore();
  store.failNextCommit();
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, loginKey, lister(listed, calls));
  expect(result).toEqual({ kind: 'failed', reason: 'stateWriteFailed' });
  expect(calls).toEqual([`withLogin ${loginKey}`, 'openJournal', `listAccounts ${oldSession}`, `commit {false,${newSession}}`]);
  expect(loginRow(store)).toEqual({ authHalted: false, session: oldSession, journalOpen: true });
});

test('uses the given login key and lists nothing for another login', async () => {
  const store = memoryStore();
  const { store: wrapped, calls } = recorded(store);
  const result = await listLogin(wrapped, '12345678', lister(listed, calls));
  expect(result).toEqual({ kind: 'failed', reason: 'accountKeyMismatch' });
  expect(calls).toEqual(['withLogin 12345678']);
});
