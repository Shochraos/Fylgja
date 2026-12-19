import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import type { FinTSTransport } from 'lib-fints';
import { accountDay } from '../../src/banking/fints/checks';
import { fakeIng, fakeIngBank, fakeNow } from '../../src/banking/fints/fake-ing-bank';
import { syncWindow } from '../../src/banking/sync-window';
import { loadAppConfig } from '../../src/config/config-loader';
import { ConfigStore } from '../../src/config/config-store';
import { type AppContext, createAppContext } from '../../src/http/app-context';
import { startServer } from '../../src/http/server';
import type { ServerSettings } from '../../src/http/server-settings';
import { closeDatabase, openDatabase } from '../../src/storage/database';
import type { DatabaseSettings } from '../../src/storage/database-settings';
import { PostgresScheduledLogins } from '../../src/storage/postgres-scheduled-logins';
import { sqlOptions } from '../../src/storage/sql-options';
import { ScheduledSync, type SyncTimer, type WorkerSummary } from '../../src/sync-jobs/scheduled-sync';

const pollAttempts = 500;
const pollIntervalMs = 20;
const runSettleMs = 30_000;
const credentialCanaries = [fakeIng.pin, fakeIng.userId];
const expectedEntries = 5;
const expectedBookings = 2;
const idleTimer: SyncTimer = { set: () => () => undefined };
const overdueMs = 91 * 86_400_000;
const minuteMs = 60_000;
const berlinClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

interface LoginJson {
  readonly id: string;
  readonly credentials: string;
  readonly run: unknown;
  readonly lastRun: { readonly kind: string; readonly result: string | null } | null;
  readonly authHalted: boolean;
  readonly sync: { readonly enabled: boolean; readonly time: string };
  readonly webSignIn: { readonly confirmedAt: string | null; readonly status: string } | null;
  readonly accounts: readonly { readonly id: string; readonly through: string | null; readonly lastResult: string | null }[];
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
  readonly send: (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => Promise<Response>;
}

interface Synced {
  readonly loginId: string;
  readonly accountId: string;
  readonly through: string | null;
  readonly entries: number;
  readonly bookings: number;
}

interface SyncCounts {
  readonly entries: number;
  readonly bookings: number;
  readonly scheduled: WorkerSummary;
  readonly webSignIn: string;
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
  const send = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<Response> => {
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

async function queried<T>(database: DatabaseSettings, query: (sql: SQL) => Promise<T>): Promise<T> {
  const sql = new SQL(sqlOptions(database));
  try {
    return await query(sql);
  } finally {
    await sql.close();
  }
}

function accountKeyOf(database: DatabaseSettings, accountId: string): Promise<string> {
  return queried(database, async (sql) => {
    const rows: { account_key: string }[] = await sql`select account_key from accounts where id = ${accountId}`;
    return rows[0]?.account_key ?? '';
  });
}

function haltedOverdue(database: DatabaseSettings, loginId: string): Promise<boolean> {
  const confirmedAt = new Date(fakeNow().getTime() - overdueMs);
  return queried(database, async (sql) => {
    const rows: { id: string }[] = await sql`
      update bank_logins set auth_halted = true, web_sign_in_confirmed_at = ${confirmedAt}
      where id = ${loginId} returning id`;
    return rows.length === 1;
  });
}

async function createdLogin(client: Client): Promise<Step<string>> {
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex');
  const setup = await answer(await client.send('POST', '/api/setup', { username: 'verifier', password }), 201, 'setup');
  if ('failed' in setup) return setup;
  const login = { bank: 'ing', label: 'Synthetic ING', username: fakeIng.userId, pin: fakeIng.pin };
  const created = await answer<LoginJson>(await client.send('POST', '/api/bank-logins', login), 201, 'create');
  if ('failed' in created) return created;
  const { enabled } = created.value.sync;
  if (enabled) return { failed: 'create: automatic sync on by default' };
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

async function syncedThroughApi(client: Client, database: DatabaseSettings, bank: Bank): Promise<Step<Synced>> {
  const loginId = await createdLogin(client);
  if ('failed' in loginId) return loginId;
  const giro = await trackedGiro(client, loginId.value);
  if ('failed' in giro) return giro;
  const { accountId, entries } = giro.value;
  const window = syncWindow(null, accountDay(fakeNow()));
  bank.use(fakeIngBank('initial', 'mt940', { accountKey: await accountKeyOf(database, accountId), ...window }).exchange);
  const synced = await completedRun(client, loginId.value, 'sync');
  if ('failed' in synced) return synced;
  const account = synced.value.accounts.find((entry) => entry.id === accountId);
  const accountResult = account?.lastResult ?? 'none';
  if (accountResult !== 'complete') return { failed: `sync account: ${accountResult}` };
  const path = `/api/accounts/${accountId}/bookings?from=${window.from}`;
  const page = await answer<{ bookings: readonly unknown[] }>(await client.send('GET', path), 200, 'bookings');
  if ('failed' in page) return page;
  return { value: { loginId: loginId.value, accountId, through: account?.through ?? null, entries, bookings: page.value.bookings.length } };
}

async function scheduledPass(
  context: AppContext,
  client: Client,
  database: DatabaseSettings,
  bank: Bank,
  synced: Synced,
): Promise<Step<WorkerSummary>> {
  const window = syncWindow(synced.through, accountDay(fakeNow()));
  const second = fakeIngBank('empty', 'mt940', { accountKey: await accountKeyOf(database, synced.accountId), ...window });
  let requests = 0;
  bank.use((target, wire) => {
    requests += 1;
    return second.exchange(target, wire);
  });
  let now = fakeNow().getTime();
  const scheduler = new ScheduledSync({
    runner: context.runner,
    logins: new PostgresScheduledLogins(context.db),
    clock: () => new Date(now),
    timer: idleTimer,
    log: () => undefined,
  });
  scheduler.start();
  const due = (Math.floor(now / minuteMs) + 1) * minuteMs;
  const sync = { enabled: true, time: berlinClock.format(due) };
  const patched = await answer<LoginJson>(
    await client.send('PATCH', `/api/bank-logins/${synced.loginId}`, { sync }),
    200,
    'automatic sync',
  );
  if ('failed' in patched) return patched;
  if (!Bun.deepEquals(patched.value.sync, sync)) return { failed: 'automatic sync: not saved' };
  now = due;
  await scheduler.tick();
  const pass = await scheduler.drained();
  await scheduler.stop();
  const login = await settledLogin(client, synced.loginId, 'scheduled');
  if ('failed' in login) return login;
  if (requests === 0) return { failed: 'scheduled: no bank request' };
  const { lastRun, accounts } = login.value;
  if (lastRun?.kind !== 'sync' || lastRun.result !== 'complete') return { failed: `scheduled: ${lastRun?.result ?? 'none'}` };
  const accountResult = accounts.find((account) => account.id === synced.accountId)?.lastResult ?? 'none';
  return accountResult === 'complete' ? { value: pass } : { failed: `scheduled account: ${accountResult}` };
}

async function confirmedWebSignIn(client: Client, database: DatabaseSettings, loginId: string): Promise<Step<string>> {
  if (!(await haltedOverdue(database, loginId))) return { failed: 'done: login not halted' };
  const before = await answer<LoginJson>(await client.send('GET', `/api/bank-logins/${loginId}`), 200, 'done');
  if ('failed' in before) return before;
  if (!before.value.authHalted || before.value.webSignIn?.status !== 'overdue') return { failed: 'done: login not halted and overdue' };
  const done = await answer<LoginJson>(await client.send('POST', `/api/bank-logins/${loginId}/web-sign-in`), 200, 'done');
  if ('failed' in done) return done;
  if (done.value.authHalted) return { failed: 'done: login still halted' };
  if (done.value.webSignIn?.confirmedAt !== fakeNow().toISOString()) return { failed: 'done: confirmation time not recorded' };
  return { value: done.value.webSignIn.status };
}

async function checkedThroughApi(context: AppContext, client: Client, database: DatabaseSettings, bank: Bank): Promise<Step<SyncCounts>> {
  const synced = await syncedThroughApi(client, database, bank);
  if ('failed' in synced) return synced;
  const scheduled = await scheduledPass(context, client, database, bank, synced.value);
  if ('failed' in scheduled) return scheduled;
  const webSignIn = await confirmedWebSignIn(client, database, synced.value.loginId);
  if ('failed' in webSignIn) return webSignIn;
  const { entries, bookings } = synced.value;
  return { value: { entries, bookings, scheduled: scheduled.value, webSignIn: webSignIn.value } };
}

function reported(label: string, synced: Step<SyncCounts>, bodies: readonly string[]): [string, boolean] {
  if (bodies.some((body) => credentialCanaries.some((canary) => body.includes(canary)))) {
    return [`${label}: a response held the credentials`, false];
  }
  if ('failed' in synced) return [`${label}: ${synced.failed}`, false];
  const { entries, bookings, scheduled, webSignIn } = synced.value;
  return [
    `${label}: ${entries} listed entries, 1 tracked account, ${bookings} bookings; scheduled pass: ${scheduled.started} started, ${scheduled.skipped} skipped; Done: web sign-in ${webSignIn}`,
    entries === expectedEntries &&
      bookings === expectedBookings &&
      scheduled.started === 1 &&
      scheduled.skipped === 0 &&
      webSignIn === 'ok',
  ];
}

async function configuredStore(path: string): Promise<ConfigStore | undefined> {
  const loaded = await loadAppConfig(path, 'createDefault');
  if ('kind' in loaded) return undefined;
  const store = new ConfigStore(path, loaded);
  const saved = await store.update((current) => ({ ...current, productId: fakeIng.productId }));
  return saved === 'saved' ? store : undefined;
}

async function checkedWithConfig(
  database: DatabaseSettings,
  sessionKey: CryptoKey,
  label: string,
  configPath: string,
  config: ConfigStore,
): Promise<[string, boolean]> {
  const db = openDatabase(database);
  const bank = switchableBank();
  const settings: ServerSettings = { database, sessionKey, publicUrl: undefined, trustedProxies: [], configPath };
  const context = createAppContext(db, settings, config, fakeNow, undefined, bank.transport);
  let server: ReturnType<typeof startServer> | undefined;
  try {
    server = startServer(context, { port: 0, hostname: '127.0.0.1', accessLog: () => undefined });
    const client = apiClient(`http://127.0.0.1:${server.port}`);
    return reported(label, await checkedThroughApi(context, client, database, bank), client.bodies);
  } finally {
    await server?.stop(true);
    await context.runner.stop(runSettleMs);
    await closeDatabase(db);
  }
}

export async function apiSyncCheck(database: DatabaseSettings, sessionKey: CryptoKey, label: string): Promise<[string, boolean]> {
  const directory = await mkdtemp(join(tmpdir(), 'fylgja-verify-config-'));
  try {
    const configPath = join(directory, 'config.yaml');
    const config = await configuredStore(configPath);
    if (config === undefined) return [`${label}: config.yaml not written`, false];
    return await checkedWithConfig(database, sessionKey, label, configPath, config);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
