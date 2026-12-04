import { expect, test } from 'bun:test';
import { hc } from 'hono/client';
import { type AppType, createApi } from '../src/http/api';
import { withOfflineContext } from './fixtures/api-routes';

type ApiClient = ReturnType<typeof hc<AppType>>;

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
  const response = await client.api.auth.oidc.link.$post();
  if (response.status === 200) return (await response.json()).url;
  if (response.status === 400 || response.status === 502) return (await response.json()).error;
  return undefined;
}

export async function oidcUnlinkFailure(client: ApiClient): Promise<'lastSignInMethod' | undefined> {
  const response = await client.api.auth.oidc.link.$delete();
  if (response.status === 409) return (await response.json()).error;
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
