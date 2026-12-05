import { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { createAppContext } from '../../src/http/app-context';
import { startServer } from '../../src/http/server';
import type { ServerSettings } from '../../src/http/server-settings';
import { closeDatabase, openDatabase } from '../../src/storage/database';

const pollAttempts = 500;
const pollIntervalMs = 20;
const runSettleMs = 30_000;
const credentialCanaries = [fakeIng.pin, fakeIng.userId];
const expectedEntries = 5;
const expectedBookings = 2;

interface LoginJson {
  readonly id: string;
  readonly credentials: string;
  readonly run: unknown;
  readonly lastRun: { readonly result: string | null } | null;
  readonly accounts: readonly { readonly id: string; readonly lastResult: string | null }[];
}

interface ListingJson {
  readonly entries: readonly { readonly iban: string | null; readonly supported: boolean }[];
}

interface Failure {
  readonly failed: string;
}

type Step<T> = { readonly value: T } | Failure;

interface Client {
  readonly bodies: string[];
  readonly send: (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<Response>;
}

interface SyncCounts {
  readonly entries: number;
  readonly bookings: number;
}

type Bank = ReturnType<typeof switchableBank>;

function switchableBank() {
  let current: FinTSTransport = fakeIngBank('several-accounts').exchange;
  return {
    transport: (): FinTSTransport => (url, wire) => current(url, wire),
    use: (exchange: FinTSTransport) => {
      current = exchange;
    },
  };
}

function apiClient(base: string): Client {
  const bodies: string[] = [];
  let cookie = '';
  const send = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> => {
    const headers: Record<string, string> = cookie === '' ? {} : { cookie };
    if (method !== 'GET') {
      headers.origin = base;
      headers['content-type'] = 'application/json';
    }
    const response = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const session = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    if (session !== '') cookie = session;
    bodies.push(await response.clone().text());
    return response;
  };
  return { bodies, send };
}

async function answer<T>(response: Response, status: number, step: string): Promise<Step<T>> {
  if (response.status !== status) return { failed: `${step} answered ${response.status}` };
  return { value: (await response.json()) as T };
}

async function settledLogin(client: Client, loginId: string, step: string): Promise<Step<LoginJson>> {
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    const login = await answer<LoginJson>(await client.send('GET', `/api/bank-logins/${loginId}`), 200, step);
    if ('failed' in login || login.value.run === null) return login;
    await Bun.sleep(pollIntervalMs);
  }
  return { failed: `${step} did not finish` };
}

async function completedRun(client: Client, loginId: string, kind: 'listing' | 'sync'): Promise<Step<LoginJson>> {
  const started = await answer<LoginJson>(await client.send('POST', `/api/bank-logins/${loginId}/${kind}`), 202, kind);
  if ('failed' in started) return started;
  const login = await settledLogin(client, loginId, kind);
  if ('failed' in login) return login;
  const result = login.value.lastRun?.result ?? 'none';
  return result === 'complete' ? login : { failed: `${kind}: ${result}` };
}

async function accountKeyOf(url: string, accountId: string): Promise<string> {
  const sql = new SQL(url);
  try {
    const rows: { account_key: string }[] = await sql`select account_key from accounts where id = ${accountId}`;
    return rows[0]?.account_key ?? '';
  } finally {
    await sql.close();
  }
}

async function createdLogin(client: Client): Promise<Step<string>> {
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
  const setup = await answer(await client.send('POST', '/api/setup', { username: 'verifier', password }), 201, 'setup');
  if ('failed' in setup) return setup;
  const login = { bank: 'ing', label: 'Synthetic ING', username: fakeIng.userId, pin: fakeIng.pin };
  const created = await answer<LoginJson>(await client.send('POST', '/api/bank-logins', login), 201, 'create');
  if ('failed' in created) return created;
  return created.value.credentials === 'stored' ? { value: created.value.id } : { failed: `create: ${created.value.credentials}` };
}

async function trackedGiro(client: Client, loginId: string): Promise<Step<{ readonly accountId: string; readonly entries: number }>> {
  const listed = await completedRun(client, loginId, 'listing');
  if ('failed' in listed) return listed;
  const listing = await answer<ListingJson>(await client.send('GET', `/api/bank-logins/${loginId}/listing`), 200, 'listing');
  if ('failed' in listing) return listing;
  const { entries } = listing.value;
  if (!entries.some((entry) => entry.iban === fakeIng.iban && entry.supported)) return { failed: 'listing: giro account missing' };
  const track = { iban: fakeIng.iban, displayName: 'Giro' };
  const tracked = await answer<{ id: string }>(await client.send('POST', `/api/bank-logins/${loginId}/accounts`, track), 201, 'track');
  return 'failed' in tracked ? tracked : { value: { accountId: tracked.value.id, entries: entries.length } };
}

async function syncedThroughApi(client: Client, url: string, bank: Bank): Promise<Step<SyncCounts>> {
  const loginId = await createdLogin(client);
  if ('failed' in loginId) return loginId;
  const giro = await trackedGiro(client, loginId.value);
  if ('failed' in giro) return giro;
  const { accountId, entries } = giro.value;
  const window = syncWindow(null, accountDay(fakeNow()));
  bank.use(fakeIngBank('initial', 'mt940', { accountKey: await accountKeyOf(url, accountId), ...window }).exchange);
  const synced = await completedRun(client, loginId.value, 'sync');
  if ('failed' in synced) return synced;
  const accountResult = synced.value.accounts.find((account) => account.id === accountId)?.lastResult ?? 'none';
  if (accountResult !== 'complete') return { failed: `sync account: ${accountResult}` };
  const path = `/api/accounts/${accountId}/bookings?from=${window.from}`;
  const page = await answer<{ bookings: readonly unknown[] }>(await client.send('GET', path), 200, 'bookings');
  return 'failed' in page ? page : { value: { entries, bookings: page.value.bookings.length } };
}

function reported(label: string, synced: Step<SyncCounts>, bodies: readonly string[]): [string, boolean] {
  if (bodies.some((body) => credentialCanaries.some((canary) => body.includes(canary)))) {
    return [`${label}: a response held the credentials`, false];
  }
  if ('failed' in synced) return [`${label}: ${synced.failed}`, false];
  const { entries, bookings } = synced.value;
  return [
    `${label}: ${entries} listed entries, 1 tracked account, ${bookings} bookings`,
    entries === expectedEntries && bookings === expectedBookings,
  ];
}

export async function apiSyncCheck(url: string, sessionKey: CryptoKey, label: string): Promise<[string, boolean]> {
  const db = openDatabase(url);
  const bank = switchableBank();
  const settings: ServerSettings = {
    databaseUrl: url,
    sessionKey,
    publicUrl: undefined,
    trustedProxies: [],
    port: 0,
    productId: fakeIng.productId,
  };
  const context = createAppContext(db, settings, fakeNow, undefined, bank.transport);
  let server: ReturnType<typeof startServer> | undefined;
  try {
    server = startServer(context, { port: 0, hostname: '127.0.0.1', accessLog: () => undefined });
    const client = apiClient(`http://127.0.0.1:${server.port}`);
    return reported(label, await syncedThroughApi(client, url, bank), client.bodies);
  } finally {
    await context.runner.settle(runSettleMs);
    await server?.stop(true);
    await closeDatabase(db);
  }
}
