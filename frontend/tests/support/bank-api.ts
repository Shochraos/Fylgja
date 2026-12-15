import type { BankLogin } from './fixtures';
import type { MockApi, MockReply, MockRequest } from './mock-api';

// A stateful stand-in for the bank-login routes: writes change the logins
// that later reads return, as the API would. Tests replace single handlers
// (a refusal, a held answer) and keep the rest.

/** The id the next login created through `POST /api/bank-logins` gets. */
export const newLoginId = '7c1d2e3f-4a5b-4c6d-9e8f-1a2b3c4d5e6f';

export interface BankApi {
  /** The routes, for `mockApi`. */
  readonly handlers: MockApi;
  /** The logins as the next read returns them. */
  logins(): BankLogin[];
  /** Changes one login in place. */
  update(id: string, change: Partial<BankLogin>): void;
  /** How many times the list was read so far. */
  reads(): number;
}

const ok = (json: unknown, status = 200): MockReply => ({ status, json });
const notFound: MockReply = { status: 404, json: { error: 'notFound' } };

function objectBody(request: MockRequest): Record<string, unknown> {
  return typeof request.body === 'object' && request.body !== null ? (request.body as Record<string, unknown>) : {};
}

export function bankApi(initial: readonly BankLogin[]): BankApi {
  let logins = initial.map((login) => ({ ...login }));
  let reads = 0;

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
    'POST /api/bank-logins/:id/recover': (request) => {
      if (find(request.params.id) === undefined) return notFound;
      update(request.params.id ?? '', { interrupted: false, authHalted: true });
      return ok({ result: 'recovered' });
    },
  };

  return { handlers, logins: () => logins, update, reads: () => reads };
}
