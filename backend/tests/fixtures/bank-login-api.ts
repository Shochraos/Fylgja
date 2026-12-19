import { expect } from 'bun:test';
import type { FinTSTransport } from 'lib-fints';
import { newSessionToken } from '../../src/auth/session-token';
import { fakeIng, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import type { ListedEntry } from '../../src/banking/listed-entry';
import { type ApiServer, type ApiServerOptions, withServer } from './api-server';

export const newLogin = { bank: 'ing', label: 'Giro login', username: fakeIng.userId, pin: fakeIng.pin };
export const credentialCanaries = [fakeIng.pin, fakeIng.userId];
export const missingId = '00000000-0000-4000-8000-000000000000';
export const now = fakeNow().toISOString();
export const otherCredentials = { username: 'second-customer', pin: 'second-secret' };
export const newCredentials = { username: 'third-customer', pin: 'third-secret' };
export const earlier = new Date('2026-01-10T08:00:00.000Z');
export const session = new Uint8Array([1, 2, 3]);

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RunJson {
  readonly kind: string;
  readonly startedAt: string;
}

export interface LoginBody {
  readonly id: string;
  readonly bank: string;
  readonly label: string;
  readonly credentials: string;
  readonly authHalted: boolean;
  readonly approvalNeededSince: string | null;
  readonly webSignIn: { readonly confirmedAt: string | null; readonly dueAt: string | null; readonly status: string } | null;
  readonly interrupted: boolean;
  readonly run: RunJson | null;
  readonly lastRun: Record<string, unknown> | null;
  readonly accounts: readonly Record<string, unknown>[];
  readonly depots: readonly Record<string, unknown>[];
  readonly sync: { readonly enabled: boolean; readonly time: string };
}

export interface Member {
  readonly id: string;
  readonly cookie: string;
}

export interface Gate {
  readonly exchange: FinTSTransport;
  readonly open: () => void;
}

export interface BankHarness {
  readonly server: ApiServer;
  readonly lines: readonly string[];
  readonly use: (exchange: FinTSTransport) => void;
  readonly built: () => number;
  readonly call: (method: Method, path: string, cookie: string, body?: unknown) => Promise<Response>;
  readonly raw: (path: string, init: RequestInit) => Promise<Response>;
}

export function withBankHarness(run: (harness: BankHarness) => Promise<void>, options: ApiServerOptions = {}): Promise<void> {
  const lines: string[] = [];
  const bodies: string[] = [];
  let current: FinTSTransport = () => Promise.reject(new Error('offline'));
  let built = 0;
  return withServer(
    async (server) => {
      const raw = async (path: string, init: RequestInit): Promise<Response> => {
        const response = await fetch(`${server.base}${path}`, init);
        bodies.push(await response.clone().text());
        return response;
      };
      const call = (method: Method, path: string, cookie: string, body?: unknown): Promise<Response> => {
        const headers: Record<string, string> = { cookie };
        if (method !== 'GET') {
          headers.origin = server.origin;
          headers['content-type'] = 'application/json';
        }
        return raw(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      };
      const use = (exchange: FinTSTransport): void => {
        current = exchange;
      };
      await run({ server, lines, use, built: () => built, call, raw });
      const texts = [...bodies, ...server.texts];
      expect(texts.length).toBeGreaterThan(0);
      expect(lines.length).toBeGreaterThan(0);
      for (const canary of credentialCanaries) {
        expect(texts.filter((text) => text.includes(canary))).toEqual([]);
        expect(lines.filter((line) => line.includes(canary))).toEqual([]);
      }
    },
    {
      clock: fakeNow,
      bankTransport: () => {
        built += 1;
        return (url, wire) => current(url, wire);
      },
      config: { productId: fakeIng.productId },
      accessLog: (line) => {
        lines.push(line);
      },
      ...options,
    },
  );
}

export async function member(harness: BankHarness, username: string, isAdmin = false): Promise<Member> {
  const { app } = harness.server;
  const user = await app.users.create({ username, displayName: username, passwordHash: null, isAdmin }, fakeNow());
  if (user === 'usernameTaken') throw new Error(`${username} taken`);
  const { token, hash } = newSessionToken();
  await app.sessions.create(user.id, hash, fakeNow());
  return { id: user.id, cookie: `fylgja_session=${token}` };
}

export async function expectFailure(response: Response, status: number, reason: string): Promise<void> {
  expect(`${response.status} ${await response.text()}`).toBe(`${status} {"error":"${reason}"}`);
}

export async function createdLogin(harness: BankHarness, cookie: string, body: unknown = newLogin): Promise<LoginBody> {
  const response = await harness.call('POST', '/api/bank-logins', cookie, body);
  expect(response.status).toBe(201);
  return (await response.json()) as LoginBody;
}

export async function loginOf(harness: BankHarness, id: string, cookie: string): Promise<LoginBody> {
  const response = await harness.call('GET', `/api/bank-logins/${id}`, cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as LoginBody;
}

export async function loginsOf(harness: BankHarness, cookie: string): Promise<readonly LoginBody[]> {
  const response = await harness.call('GET', '/api/bank-logins', cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { logins: LoginBody[] }).logins;
}

export async function settled(harness: BankHarness, id: string, cookie: string): Promise<LoginBody> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const login = await loginOf(harness, id, cookie);
    if (login.run === null) return login;
    await Bun.sleep(20);
  }
  throw new Error('the run did not finish');
}

export async function runStartRecorded(harness: BankHarness, id: string, cookie: string): Promise<LoginBody> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const login = await loginOf(harness, id, cookie);
    if (login.lastRun !== null && login.lastRun.finishedAt === null) return login;
    await Bun.sleep(20);
  }
  throw new Error('the run start was not recorded');
}

export function gatedExchange(): Gate {
  const gate = Promise.withResolvers<void>();
  const exchange: FinTSTransport = async () => {
    await gate.promise;
    throw new Error('offline');
  };
  return { exchange, open: () => gate.resolve() };
}

export async function storedUsername(harness: BankHarness, id: string): Promise<string> {
  const opened = await harness.server.app.bankCredentials.open(id);
  return opened.kind === 'opened' ? opened.credentials.username : opened.kind;
}

export function listedAccount(iban: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return {
    labels: {},
    entryKind: 'account',
    iban,
    depotNumber: null,
    currency: 'EUR',
    bankKind: 'checking',
    supported: true,
    ...overrides,
  };
}

export function listedDepot(depotNumber: string, overrides: Partial<ListedEntry<unknown>> = {}): ListedEntry<unknown> {
  return { labels: {}, entryKind: 'depot', iban: null, depotNumber, currency: 'EUR', bankKind: 'depot', supported: true, ...overrides };
}

export async function listedLogin(
  harness: BankHarness,
  cookie: string,
  entries: readonly ListedEntry<unknown>[],
  username = fakeIng.userId,
): Promise<string> {
  const { id } = await createdLogin(harness, cookie, { ...newLogin, username });
  await harness.server.app.loginRuns.replaceListing(id, entries, fakeNow());
  return id;
}

export async function trackedId(response: Response): Promise<string> {
  const text = await response.text();
  expect(`${response.status} ${text.replace(/[0-9a-f-]{36}/, 'ID')}`).toBe('201 {"id":"ID"}');
  return (JSON.parse(text) as { id: string }).id;
}

export function numbered(index: number): string {
  return `DE00500105170000${String(index).padStart(6, '0')}`;
}

export async function trackedAccount(harness: BankHarness, loginId: string, userId: string): Promise<{ id: string; key: string }> {
  const [account]: { id: string }[] = await harness.server.sql`
    insert into accounts (account_key, bank_code, iban, currency, login_id, created_at)
    values (${fakeIng.accountKey}, '50010517', ${fakeIng.iban}, 'EUR', ${loginId}, now()) returning id`;
  if (account === undefined) throw new Error('no account');
  await harness.server.sql`insert into account_access (account_id, user_id, role) values (${account.id}, ${userId}, 'owner')`;
  return { id: account.id, key: fakeIng.accountKey };
}
