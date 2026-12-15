import type { ManualAccount, ManualBank } from './fixtures';
import type { MockApi, MockReply, MockRequest } from './mock-api';

// A stateful stand-in for the manual bank, account and entry routes: writes
// change what later reads of `GET /api/manual-accounts` return, as the API
// would. Tests replace single handlers (a refusal) and keep the rest.

export interface ManualApi {
  /** The routes, for `mockApi`. */
  readonly handlers: MockApi;
  readonly banks: () => readonly ManualBank[];
  readonly accounts: () => readonly ManualAccount[];
}

/** The id the n-th bank or account the mock creates gets. */
export function createdManualId(count: number): string {
  return `1f2a3b4c-5d6e-4f7a-8b9c-${count.toString(16).padStart(12, '0')}`;
}

const notFound: MockReply = { status: 404, json: { error: 'notFound' } };
const done: MockReply = { status: 204 };

function objectBody(request: MockRequest): Record<string, unknown> {
  return typeof request.body === 'object' && request.body !== null ? (request.body as Record<string, unknown>) : {};
}

export function manualApi(initialBanks: readonly ManualBank[], initialAccounts: readonly ManualAccount[]): ManualApi {
  let banks = [...initialBanks];
  let accounts = [...initialAccounts];
  let created = 0;

  const nextId = () => {
    created += 1;
    return createdManualId(created);
  };
  const owned = (id: string | undefined) => accounts.find((account) => account.id === id && account.role === 'owner');
  const replace = (id: string, change: Partial<ManualAccount>) => {
    accounts = accounts.map((account) => (account.id === id ? { ...account, ...change } : account));
  };
  const entryOf = (day: string, body: Record<string, unknown>): NonNullable<ManualAccount['latest']> => ({
    day,
    amountMinor: String(body.amountMinor),
    paidInMinor: typeof body.paidInMinor === 'string' ? body.paidInMinor : null,
  });
  /** The newest entry stays the newest: an older day does not replace it. */
  const record = (account: ManualAccount, entry: NonNullable<ManualAccount['latest']>) => {
    if (account.latest === null || account.latest.day <= entry.day) replace(account.id, { latest: entry });
  };

  const handlers: MockApi = {
    'GET /api/manual-accounts': () => ({ status: 200, json: { banks, accounts } }),
    'POST /api/manual-banks': (request) => {
      const bank = { id: nextId(), name: String(objectBody(request).name).trim() };
      banks = [...banks, bank];
      return { status: 201, json: { id: bank.id } };
    },
    'PATCH /api/manual-banks/:id': (request) => {
      if (!banks.some(({ id }) => id === request.params.id)) return notFound;
      const name = String(objectBody(request).name).trim();
      banks = banks.map((bank) => (bank.id === request.params.id ? { ...bank, name } : bank));
      return done;
    },
    'DELETE /api/manual-banks/:id': (request) => {
      if (!banks.some(({ id }) => id === request.params.id)) return notFound;
      banks = banks.filter(({ id }) => id !== request.params.id);
      accounts = accounts.filter(({ bankId }) => bankId !== request.params.id);
      return done;
    },
    'PUT /api/manual-banks/:id/balances': (request) => {
      const body = objectBody(request);
      const entries = (body.entries ?? []) as readonly Record<string, unknown>[];
      const targets = entries.map((entry) => owned(String(entry.accountId)));
      if (targets.some((account) => account === undefined || account.bankId !== request.params.id)) return notFound;
      entries.forEach((entry, index) => {
        const account = targets[index];
        if (account !== undefined) record(account, entryOf(String(body.day), entry));
      });
      return done;
    },
    'POST /api/manual-accounts': (request) => {
      const body = objectBody(request);
      const account: ManualAccount = {
        id: nextId(),
        role: 'owner',
        sharedBy: null,
        bankId: typeof body.bankId === 'string' ? body.bankId : null,
        displayName: String(body.displayName).trim(),
        kind: body.kind as ManualAccount['kind'],
        currency: String(body.currency),
        latest: null,
      };
      accounts = [...accounts, account];
      return { status: 201, json: { id: account.id } };
    },
    'PATCH /api/manual-accounts/:id': (request) => {
      const account = owned(request.params.id);
      if (account === undefined) return notFound;
      const body = objectBody(request);
      replace(account.id, {
        ...(typeof body.displayName === 'string' ? { displayName: body.displayName.trim() } : {}),
        ...(typeof body.kind === 'string' ? { kind: body.kind as ManualAccount['kind'] } : {}),
      });
      return done;
    },
    'DELETE /api/manual-accounts/:id': (request) => {
      if (owned(request.params.id) === undefined) return notFound;
      accounts = accounts.filter(({ id }) => id !== request.params.id);
      return done;
    },
    'PUT /api/manual-accounts/:id/entries/:day': (request) => {
      const account = owned(request.params.id);
      if (account === undefined) return notFound;
      record(account, entryOf(request.params.day ?? '', objectBody(request)));
      return done;
    },
  };

  return { handlers, banks: () => banks, accounts: () => accounts };
}
