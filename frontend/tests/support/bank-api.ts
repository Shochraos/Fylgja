import { expect } from '@playwright/test';
import type { BankLogin, ListingEntry } from './fixtures';
import type { MockApi, MockReply, MockRequest } from './mock-api';

// A stateful stand-in for the bank-login routes, the last listing of each
// login and tracking from it: writes change the logins and listings that later
// reads return, as the API would. Tests replace single handlers (a refusal, a
// held answer) and keep the rest.

/** The id the next login created through `POST /api/bank-logins` gets. */
export const newLoginId = '7c1d2e3f-4a5b-4c6d-9e8f-1a2b3c4d5e6f';

/** A listed entry as the bank gave it; whether the user tracks it is worked out from the logins. */
export type BankListed = Omit<ListingEntry, 'tracked'> & { readonly trackedElsewhere?: boolean };

export type RunResult = NonNullable<NonNullable<BankLogin['lastRun']>['result']>;

export interface BankApi {
  /** The routes, for `mockApi`. */
  readonly handlers: MockApi;
  /** The logins as the next read returns them. */
  logins(): BankLogin[];
  /** Changes one login in place. */
  update(id: string, change: Partial<BankLogin>): void;
  /** Waits until the login's run has started, then ends it with `result`, as the server does when the run finishes. */
  finishRun(id: string, result?: RunResult): Promise<void>;
  /** How many times the list was read so far. */
  reads(): number;
}

const ok = (json: unknown, status = 200): MockReply => ({ status, json });
const notFound: MockReply = { status: 404, json: { error: 'notFound' } };

function objectBody(request: MockRequest): Record<string, unknown> {
  return typeof request.body === 'object' && request.body !== null ? (request.body as Record<string, unknown>) : {};
}

/** A fixed id for the n-th account or depot the mock tracks. */
function trackedId(count: number): string {
  return `0e1f2a3b-4c5d-4e6f-8a7b-${count.toString(16).padStart(12, '0')}`;
}

export function bankApi(initial: readonly BankLogin[], listings: Readonly<Record<string, readonly BankListed[]>> = {}): BankApi {
  let logins = initial.map((login) => ({ ...login }));
  let reads = 0;
  let tracked = 0;

  const find = (id: string | undefined) => logins.find((login) => login.id === id);
  const update = (id: string, change: Partial<BankLogin>) => {
    logins = logins.map((login) => (login.id === id ? { ...login, ...change } : login));
  };
  /** Applies `change` to the login the request names and answers it with `status`. */
  const changed =
    (change: (login: BankLogin, request: MockRequest) => Partial<BankLogin>, status = 200) =>
    (request: MockRequest): MockReply => {
      const login = find(request.params.id);
      if (login === undefined) return notFound;
      update(login.id, change(login, request));
      return ok(find(login.id), status);
    };
  const startRun = (kind: 'sync' | 'listing') => changed(() => ({ run: { kind, startedAt: new Date().toISOString() } }), 202);
  const finishRun = async (id: string, result: RunResult = 'complete') => {
    // A click returns before the page's request arrives here, so the run may not have started yet.
    await expect.poll(() => find(id)?.run ?? null, { message: 'the bank run to start' }).not.toBeNull();
    const login = find(id);
    if (login === undefined || login.run === null) return;
    const finishedAt = new Date().toISOString();
    update(id, { run: null, lastRun: { kind: login.run.kind, startedAt: login.run.startedAt, finishedAt, result, reason: null } });
  };
  const isTracked = (login: BankLogin, entry: BankListed) =>
    entry.trackedElsewhere === true ||
    (entry.iban !== null && login.accounts.some(({ iban }) => iban === entry.iban)) ||
    (entry.depotNumber !== null && login.depots.some(({ depotNumber }) => depotNumber === entry.depotNumber));
  const listed = (request: MockRequest) => listings[request.params.id ?? ''] ?? [];
  const untrack =
    (kind: 'accounts' | 'depots') =>
    (request: MockRequest): MockReply => {
      const holder = logins.find((login) => login[kind].some(({ id }) => id === request.params.id));
      if (holder === undefined) return notFound;
      if (holder.run !== null) return { status: 409, json: { error: 'runInProgress' } };
      update(holder.id, { [kind]: holder[kind].filter(({ id }) => id !== request.params.id) });
      return { status: 204 };
    };

  const handlers: MockApi = {
    'GET /api/bank-logins': () => {
      reads += 1;
      return ok({ logins });
    },
    'POST /api/bank-logins': (request) => {
      const body = objectBody(request);
      const sync = (body.sync ?? { enabled: false, time: '06:00' }) as BankLogin['sync'];
      const created: BankLogin = {
        id: newLoginId,
        bank: 'ing',
        label: String(body.label),
        credentials: 'stored',
        authHalted: false,
        approvalNeededSince: null,
        webSignIn: { confirmedAt: new Date().toISOString(), dueAt: null, status: 'ok' },
        interrupted: false,
        run: null,
        lastRun: null,
        accounts: [],
        depots: [],
        sync,
      };
      logins = [...logins, created];
      return ok(created, 201);
    },
    'PATCH /api/bank-logins/:id': changed((login, request) => {
      const body = objectBody(request);
      const sync = body.sync as Partial<BankLogin['sync']> | undefined;
      return {
        ...(typeof body.label === 'string' ? { label: body.label.trim() } : {}),
        ...(sync === undefined ? {} : { sync: { ...login.sync, ...sync } }),
      };
    }),
    'PUT /api/bank-logins/:id/credentials': (request) => {
      if (find(request.params.id) === undefined) return notFound;
      update(request.params.id ?? '', { credentials: 'stored', authHalted: false });
      return { status: 204 };
    },
    'DELETE /api/bank-logins/:id': (request) => {
      if (find(request.params.id) === undefined) return notFound;
      logins = logins.filter((login) => login.id !== request.params.id);
      return { status: 204 };
    },
    'POST /api/bank-logins/:id/sync': startRun('sync'),
    'POST /api/bank-logins/:id/listing': startRun('listing'),
    'POST /api/bank-logins/:id/web-sign-in': changed(() => ({
      authHalted: false,
      webSignIn: { confirmedAt: new Date().toISOString(), dueAt: null, status: 'ok' },
    })),
    'GET /api/bank-logins/:id/listing': (request) => {
      const login = find(request.params.id);
      if (login === undefined) return notFound;
      const entries = listed(request).map((listedEntry) => {
        const { trackedElsewhere: _elsewhere, ...entry } = listedEntry;
        return { ...entry, tracked: isTracked(login, listedEntry) };
      });
      return ok({ listedAt: entries.length === 0 ? null : (login.lastRun?.finishedAt ?? null), entries });
    },
    'POST /api/bank-logins/:id/accounts': (request) => {
      const login = find(request.params.id);
      if (login === undefined) return notFound;
      const body = objectBody(request);
      const entry = listed(request).find(({ iban }) => iban !== null && iban === body.iban);
      if (entry === undefined) return { status: 400, json: { error: 'notInListing' } };
      if (!entry.supported) return { status: 400, json: { error: 'entryUnsupported' } };
      if (isTracked(login, entry)) return { status: 409, json: { error: 'alreadyTracked' } };
      const kind = (body.kind ?? entry.bankKind) as BankLogin['accounts'][number]['kind'] | 'depot' | undefined;
      if (kind === undefined || kind === null || kind === 'depot') return { status: 400, json: { error: 'kindRequired' } };
      tracked += 1;
      const id = trackedId(tracked);
      const account = {
        id,
        displayName: String(body.displayName),
        iban: String(body.iban),
        kind,
        through: null,
        lastResult: null,
        lastReason: null,
      };
      update(login.id, { accounts: [...login.accounts, account] });
      return ok({ id }, 201);
    },
    'POST /api/bank-logins/:id/depots': (request) => {
      const login = find(request.params.id);
      if (login === undefined) return notFound;
      const body = objectBody(request);
      const entry = listed(request).find(({ depotNumber }) => depotNumber !== null && depotNumber === body.depotNumber);
      if (entry === undefined) return { status: 400, json: { error: 'notInListing' } };
      tracked += 1;
      const id = trackedId(tracked);
      const depot = {
        id,
        displayName: String(body.displayName),
        depotNumber: String(body.depotNumber),
        through: null,
        lastResult: null,
        lastReason: null,
      };
      update(login.id, { depots: [...login.depots, depot] });
      return ok({ id }, 201);
    },
    'DELETE /api/accounts/:id': untrack('accounts'),
    'DELETE /api/depots/:id': untrack('depots'),
    'POST /api/bank-logins/:id/recover': (request) => {
      if (find(request.params.id) === undefined) return notFound;
      update(request.params.id ?? '', { interrupted: false, authHalted: true });
      return ok({ result: 'recovered' });
    },
  };

  return { handlers, logins: () => logins, update, finishRun, reads: () => reads };
}
