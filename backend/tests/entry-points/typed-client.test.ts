import { expect, test } from 'bun:test';
import { hc } from 'hono/client';
import { type AppType, createApi } from '../../src/http/api';
import { withOfflineContext } from '../fixtures/api-routes';

type ApiClient = ReturnType<typeof hc<AppType>>;

const jsonType = { headers: { 'Content-Type': 'application/json' } };

export async function signedInUsername(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.auth.login.$post({ json: { username: 'alice', password: 'a long enough passphrase' } });
  if (response.status === 200) return (await response.json()).user.username;
  return undefined;
}

export async function loginFailure(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.auth.login.$post({ json: {} });
  if (response.status === 401) return (await response.json()).error;
  return undefined;
}

export async function oidcLinkUrl(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.auth.oidc.link.$post({ json: {} });
  if (response.status === 200) return (await response.json()).url;
  if (response.status === 400 || response.status === 502) return (await response.json()).error;
  return undefined;
}

export async function oidcUnlinkFailure(client: ApiClient): Promise<'lastSignInMethod' | undefined> {
  const response = await client.api.auth.oidc.link.$delete(undefined, jsonType);
  if (response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function itemLabels(client: ApiClient): Promise<readonly string[] | undefined> {
  const response = await client.api.accounts.$get();
  if (response.status === 200) return (await response.json()).items.map((item) => `${item.kind} ${item.id} ${item.role}`);
  return undefined;
}

export async function newestBookingAmount(client: ApiClient, id: string): Promise<string | null | undefined> {
  const response = await client.api.accounts[':id'].bookings.$get({ param: { id }, query: { from: '2026-01-01', limit: '10' } });
  if (response.status === 200) {
    const page = await response.json();
    return page.nextCursor ?? page.bookings[0]?.amountMinor;
  }
  return undefined;
}

export async function latestHoldingValue(client: ApiClient, id: string): Promise<string | null | undefined> {
  const response = await client.api.depots[':id'].latest.$get({ param: { id } });
  if (response.status === 200) return (await response.json()).holdings[0]?.value?.amountMinor ?? null;
  return undefined;
}

export async function statementTotal(client: ApiClient, id: string, statementId: string): Promise<string | undefined> {
  const response = await client.api.depots[':id'].statements[':statementId'].$get({ param: { id, statementId } });
  if (response.status === 200) return (await response.json()).statement?.total?.amountMinor;
  if (response.status === 404) return (await response.json()).error;
  return undefined;
}

export async function setupNeeded(client: ApiClient): Promise<boolean | undefined> {
  const response = await client.api.setup.$get();
  return response.status === 200 ? (await response.json()).needed : undefined;
}

export async function firstAdmin(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.setup.$post({ json: { username: 'root', password: 'a long enough passphrase', displayName: 'Root' } });
  if (response.status === 201) return (await response.json()).user.id;
  if (response.status === 400 || response.status === 403) return (await response.json()).error;
  return undefined;
}

export async function registrationOpen(client: ApiClient): Promise<boolean | undefined> {
  const response = await client.api.auth.options.$get();
  return response.status === 200 ? (await response.json()).registration : undefined;
}

export async function registeredName(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.auth.register.$post({ json: { username: 'bob', password: 'a long enough passphrase' } });
  if (response.status === 201) return (await response.json()).user.displayName;
  if (response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function mustChangePassword(client: ApiClient): Promise<boolean | undefined> {
  const response = await client.api.auth.me.$get();
  return response.status === 200 ? (await response.json()).user.mustChangePassword : undefined;
}

export async function passwordChanged(client: ApiClient): Promise<boolean> {
  const response = await client.api.auth.password.$post({ json: { current: 'old passphrase here', next: 'a brand new passphrase' } });
  return response.status === 204;
}

export async function signedOut(client: ApiClient): Promise<boolean> {
  return (await client.api.auth.logout.$post(undefined, jsonType)).status === 204;
}

export async function adminNames(client: ApiClient): Promise<readonly string[] | undefined> {
  const response = await client.api.admin.users.$get();
  if (response.status === 200) return (await response.json()).users.filter((user) => user.isAdmin).map((user) => user.username);
  return undefined;
}

export async function temporaryPassword(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api.admin.users[':id']['password-reset'].$post({ param: { id } }, jsonType);
  return response.status === 200 ? (await response.json()).temporaryPassword : undefined;
}

export async function demoted(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.admin.users[':id'].admin.$post({ param: { id }, json: { admin: false } })).status === 204;
}

export async function disabled(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.admin.users[':id'].disable.$post({ param: { id } }, jsonType)).status === 204;
}

export async function enabled(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.admin.users[':id'].enable.$post({ param: { id } }, jsonType)).status === 204;
}

export async function deleted(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.admin.users[':id'].$delete({ param: { id } }, jsonType)).status === 204;
}

export async function oidcIssuer(client: ApiClient): Promise<string | null | undefined> {
  const response = await client.api.admin.settings.$get();
  return response.status === 200 ? ((await response.json()).oidc?.issuer ?? null) : undefined;
}

export async function registrationSaved(client: ApiClient): Promise<boolean> {
  return (await client.api.admin.settings.$put({ json: { registrationOpen: true } })).status === 204;
}

export async function itemNumbers(client: ApiClient): Promise<readonly string[] | undefined> {
  const response = await client.api.accounts.$get();
  if (response.status !== 200) return undefined;
  return (await response.json()).items.map((item) => (item.kind === 'depot' ? item.depotNumber : item.iban));
}

export async function pendingDescriptions(client: ApiClient, id: string): Promise<readonly (string | null)[] | undefined> {
  const response = await client.api.accounts[':id'].pending.$get({ param: { id } });
  return response.status === 200 ? (await response.json()).pending.map((entry) => entry.description) : undefined;
}

export async function newestBalance(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api.accounts[':id'].balances.$get({ param: { id }, query: { from: '2026-01-01', to: '2026-01-31' } });
  return response.status === 200 ? (await response.json()).balances[0]?.amountMinor : undefined;
}

export async function lastRunResult(client: ApiClient, id: string): Promise<string | null | undefined> {
  const response = await client.api.accounts[':id'].runs.$get({ param: { id }, query: { limit: '1' } });
  return response.status === 200 ? ((await response.json()).runs[0]?.result ?? null) : undefined;
}

export async function statementDates(client: ApiClient, id: string): Promise<readonly string[] | undefined> {
  const response = await client.api.depots[':id'].statements.$get({ param: { id }, query: { limit: '5' } });
  return response.status === 200 ? (await response.json()).statements.map((statement) => statement.statementDate) : undefined;
}

export async function bankLoginLabels(client: ApiClient): Promise<readonly string[] | undefined> {
  const response = await client.api['bank-logins'].$get();
  if (response.status === 200)
    return (await response.json()).logins.map((login) => `${login.bank} ${login.label} ${login.run?.kind ?? 'idle'}`);
  return undefined;
}

export async function createdLoginId(client: ApiClient): Promise<string | undefined> {
  const response = await client.api['bank-logins'].$post({ json: { bank: 'ing', label: 'Giro', username: 'user', pin: 'pin' } });
  if (response.status === 201) return (await response.json()).id;
  if (response.status === 400 || response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function renamedLabel(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api['bank-logins'][':id'].$patch({ param: { id }, json: { label: 'Joint' } });
  return response.status === 200 ? (await response.json()).label : undefined;
}

export async function credentialsReplaced(client: ApiClient, id: string): Promise<boolean> {
  return (
    (await client.api['bank-logins'][':id'].credentials.$put({ param: { id }, json: { username: 'user', pin: 'pin' } })).status === 204
  );
}

export async function startedRunKind(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api['bank-logins'][':id'].sync.$post({ param: { id } }, jsonType);
  if (response.status === 202) return (await response.json()).run?.kind;
  if (response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function listingStarted(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api['bank-logins'][':id'].listing.$post({ param: { id } }, jsonType)).status === 202;
}

export async function recoveryResult(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api['bank-logins'][':id'].recover.$post({ param: { id } }, jsonType);
  return response.status === 200 ? (await response.json()).result : undefined;
}

export async function loginDeleted(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api['bank-logins'][':id'].$delete({ param: { id } }, jsonType)).status === 204;
}

export async function listedIbans(client: ApiClient, id: string): Promise<readonly (string | null)[] | undefined> {
  const response = await client.api['bank-logins'][':id'].listing.$get({ param: { id } });
  return response.status === 200 ? (await response.json()).entries.map((entry) => entry.iban) : undefined;
}

export async function trackedAccountId(client: ApiClient, id: string): Promise<string | undefined> {
  const json = { iban: 'DE02500105170000000000', displayName: 'Giro', kind: 'checking' };
  const response = await client.api['bank-logins'][':id'].accounts.$post({ param: { id }, json });
  if (response.status === 201) return (await response.json()).id;
  if (response.status === 400 || response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function trackedDepotId(client: ApiClient, id: string): Promise<string | undefined> {
  const response = await client.api['bank-logins'][':id'].depots.$post({
    param: { id },
    json: { depotNumber: '45', displayName: 'Depot' },
  });
  if (response.status === 201) return (await response.json()).id;
  if (response.status === 400 || response.status === 409) return (await response.json()).error;
  return undefined;
}

export async function accountChanged(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.accounts[':id'].$patch({ param: { id }, json: { displayName: 'Giro', kind: 'savings' } })).status === 204;
}

export async function accountRemoved(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.accounts[':id'].$delete({ param: { id } }, jsonType)).status === 204;
}

export async function depotChanged(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.depots[':id'].$patch({ param: { id }, json: { displayName: 'Depot' } })).status === 204;
}

export async function depotRemoved(client: ApiClient, id: string): Promise<boolean> {
  return (await client.api.depots[':id'].$delete({ param: { id } }, jsonType)).status === 204;
}

export async function savedTheme(client: ApiClient): Promise<string | undefined> {
  const response = await client.api.preferences.$patch({ json: { theme: 'dark', hideAmounts: true } });
  if (response.status === 200) return (await response.json()).preferences.theme;
  if (response.status === 400) return (await response.json()).error;
  return undefined;
}

export async function savedCategoriesOptions(client: ApiClient): Promise<boolean | undefined> {
  const response = await client.api.preferences.views[':page'].$put({
    param: { page: 'categories' },
    json: { panelOpen: true, groupSmallShares: false, includePending: true, layout: null },
  });
  if (response.status === 200) return (await response.json()).options.panelOpen;
  return undefined;
}

test('the typed client narrows the health body by status', async () => {
  await withOfflineContext(async (context) => {
    const api = createApi(context);
    const client = hc<AppType>('http://localhost', { fetch: (input: RequestInfo | URL, init?: RequestInit) => api.request(input, init) });
    const response = await client.api.health.$get();
    expect(response.status).toBe(200);
    if (response.status === 200) expect((await response.json()).ok).toBe(true);
  });
});

test('body-less writes send Content-Type: application/json through the headers option', async () => {
  const sent: string[] = [];
  const recording = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push(`${request.method} ${new URL(request.url).pathname} ${request.headers.get('content-type')}`);
    return new Response(null, { status: 204 });
  };
  const client = hc<AppType>('http://localhost', { fetch: recording });
  const id = '00000000-0000-4000-8000-000000000001';
  await signedOut(client);
  await oidcLinkUrl(client);
  await oidcUnlinkFailure(client);
  await temporaryPassword(client, id);
  await disabled(client, id);
  await enabled(client, id);
  await deleted(client, id);
  await listingStarted(client, id);
  await startedRunKind(client, id);
  await recoveryResult(client, id);
  await loginDeleted(client, id);
  await accountRemoved(client, id);
  await depotRemoved(client, id);
  expect(sent).toEqual([
    'POST /api/auth/logout application/json',
    'POST /api/auth/oidc/link application/json',
    'DELETE /api/auth/oidc/link application/json',
    `POST /api/admin/users/${id}/password-reset application/json`,
    `POST /api/admin/users/${id}/disable application/json`,
    `POST /api/admin/users/${id}/enable application/json`,
    `DELETE /api/admin/users/${id} application/json`,
    `POST /api/bank-logins/${id}/listing application/json`,
    `POST /api/bank-logins/${id}/sync application/json`,
    `POST /api/bank-logins/${id}/recover application/json`,
    `DELETE /api/bank-logins/${id} application/json`,
    `DELETE /api/accounts/${id} application/json`,
    `DELETE /api/depots/${id} application/json`,
  ]);
});
