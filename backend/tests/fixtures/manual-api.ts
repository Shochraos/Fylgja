import { expect } from 'bun:test';
import { accountDay } from '../../src/banking/fints/checks';
import { addDays } from '../../src/dates/calendar-month';
import { type ApiServer, apiServerStart, withServer } from './api-server';
import { signedIn } from './read-api-data';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export const missing = '00000000-0000-4000-8000-000000000000';

export const today = accountDay(apiServerStart);

export const tomorrow = addDays(today, 1);

export interface ManualListingJson {
  readonly banks: readonly { readonly id: string; readonly name: string }[];
  readonly accounts: readonly {
    readonly id: string;
    readonly role: 'owner' | 'viewer';
    readonly sharedBy: { readonly username: string; readonly displayName: string } | null;
    readonly bankId: string | null;
    readonly displayName: string;
    readonly kind: string;
    readonly currency: string;
    readonly latest: { readonly day: string; readonly amountMinor: string; readonly paidInMinor: string | null } | null;
  }[];
}

export function withManualServer(run: (server: ApiServer) => Promise<void>): Promise<void> {
  let tick = 0;
  return withServer(run, {
    clock: () => {
      tick += 1;
      return new Date(apiServerStart.getTime() + tick);
    },
  });
}

export interface ManualEntryJson {
  readonly day: string;
  readonly amountMinor: string;
  readonly paidInMinor: string | null;
}

export function call(server: ApiServer, method: Method, path: string, cookie?: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = cookie === undefined ? {} : { cookie };
  if (method !== 'GET') {
    headers.origin = server.origin;
    headers['content-type'] = 'application/json';
  }
  return fetch(`${server.base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

export async function expectAnswer(response: Response, status: number, reason?: string): Promise<void> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toBe(`${status} ${reason === undefined ? text : `{"error":"${reason}"}`}`);
}

export async function manualUser(server: ApiServer, username: string): Promise<string> {
  const user = await server.app.users.create({ username, displayName: username, passwordHash: null, isAdmin: false }, apiServerStart);
  if (user === 'usernameTaken') throw new Error('taken');
  return signedIn(server.app, user.id);
}

export async function createdId(response: Response): Promise<string> {
  const text = await response.text();
  expect(`${response.status} ${text}`).toMatch(/^201 \{"id":"[0-9a-f-]{36}"\}$/);
  return (JSON.parse(text) as { id: string }).id;
}

export function newBank(server: ApiServer, cookie: string, name = 'Trade Republic'): Promise<string> {
  return call(server, 'POST', '/api/manual-banks', cookie, { name }).then(createdId);
}

export function newAccount(server: ApiServer, cookie: string, body: Record<string, unknown>): Promise<string> {
  return call(server, 'POST', '/api/manual-accounts', cookie, { displayName: 'Cash', kind: 'cash', currency: 'EUR', ...body }).then(
    createdId,
  );
}

export async function listing(server: ApiServer, cookie: string): Promise<ManualListingJson> {
  const response = await call(server, 'GET', '/api/manual-accounts', cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as ManualListingJson;
}

export async function entriesOf(server: ApiServer, cookie: string, accountId: string): Promise<ManualEntryJson[]> {
  const response = await call(server, 'GET', `/api/manual-accounts/${accountId}/entries`, cookie);
  expect(response.status).toBe(200);
  return ((await response.json()) as { entries: ManualEntryJson[] }).entries;
}

export function putEntry(server: ApiServer, cookie: string, accountId: string, day: string, body: unknown): Promise<Response> {
  return call(server, 'PUT', `/api/manual-accounts/${accountId}/entries/${day}`, cookie, body);
}
