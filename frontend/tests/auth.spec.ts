import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { brandMarkPath } from './support/brand-mark';
import { fixtureMe, type MeResponse } from './support/fixtures';
import { type MockApi, type MockReply, mockApi } from './support/mock-api';

// The auth screens against the mocked API. Assertions name URLs, requests and
// the auth forms only, so the app shell may change what `/` shows.

const signedOut: MockReply = { status: 401, json: { error: 'signInRequired' } };

/** A session that starts signed out and is signed in once the `write` request succeeds. */
function sessionAfter(write: string, me: MeResponse = fixtureMe) {
  const state = { signedIn: false };
  const overrides: MockApi = {
    'GET /api/auth/me': () => (state.signedIn ? { status: 200, json: me } : signedOut),
    [write]: () => {
      state.signedIn = true;
      return write === 'POST /api/auth/login' ? { status: 200, json: { user: me.user } } : { status: 201, json: { user: me.user } };
    },
  };
  return { state, overrides };
}

async function expectAt(page: Page, path: string) {
  await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === path);
}

async function signIn(page: Page) {
  await page.getByLabel('Username', { exact: true }).fill('testperson.alpha');
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('setup needed redirects to /setup and creates the admin', async ({ page }) => {
  const session = sessionAfter('POST /api/setup');
  const api = await mockApi(page, {
    ...session.overrides,
    'GET /api/setup': () => ({ status: 200, json: { needed: !session.state.signedIn } }),
  });
  await page.goto('/');
  await expectAt(page, '/setup');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create the first admin account');

  await page.getByLabel('Username', { exact: true }).fill('testperson.alpha');
  await page.getByLabel('Name', { exact: true }).fill('Testperson Alpha');
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Create admin account' }).click();

  await expectAt(page, '/');
  expect(api.writes.map(({ method, path, body }) => ({ method, path, body }))).toEqual([
    {
      method: 'POST',
      path: '/api/setup',
      body: { username: 'testperson.alpha', displayName: 'Testperson Alpha', password: 'correct horse battery' },
    },
  ]);
  await expect(page.getByRole('button', { name: 'Create admin account' })).toHaveCount(0);
});

test('sign-in signs in and opens the shell', async ({ page }) => {
  const session = sessionAfter('POST /api/auth/login');
  const api = await mockApi(page, session.overrides);
  await page.goto('/');
  await expectAt(page, '/sign-in');

  await signIn(page);

  await expectAt(page, '/');
  const [login] = api.writes;
  expect(login?.path).toBe('/api/auth/login');
  expect(login?.headers['content-type']).toBe('application/json');
  expect(login?.body).toEqual({ username: 'testperson.alpha', password: 'correct horse battery' });
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
});

test('wrong password shows the fixed message', async ({ page }) => {
  await mockApi(page, {
    'GET /api/auth/me': () => signedOut,
    'POST /api/auth/login': () => ({ status: 401, json: { error: 'credentialsRejected' } }),
  });
  await page.goto('/sign-in');

  await signIn(page);

  await expect(page.getByRole('alert')).toHaveText(messageFor('credentialsRejected'));
  await expectAt(page, '/sign-in');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
});

test('must-change-password user lands on /change-password and gets through', async ({ page }) => {
  const state = { changed: false };
  const api = await mockApi(page, {
    'GET /api/auth/me': () => ({
      status: 200,
      json: { ...fixtureMe, user: { ...fixtureMe.user, mustChangePassword: !state.changed } },
    }),
    'POST /api/auth/password': () => {
      state.changed = true;
      return { status: 204 };
    },
  });
  await page.goto('/');
  await expectAt(page, '/change-password');

  await page.getByLabel('Current password', { exact: true }).fill('temporary password');
  await page.getByLabel('New password', { exact: true }).fill('a much better password');
  await page.getByRole('button', { name: 'Change password' }).click();

  await expectAt(page, '/');
  expect(api.writes.map(({ path, body }) => ({ path, body }))).toEqual([
    { path: '/api/auth/password', body: { current: 'temporary password', next: 'a much better password' } },
  ]);
  await expect(page.getByRole('button', { name: 'Change password' })).toHaveCount(0);
});

test('redirect param refuses other origins', async ({ page }) => {
  const session = sessionAfter('POST /api/auth/login');
  await mockApi(page, session.overrides);
  const cases = [
    { redirect: '//evil.example', lands: '/' },
    { redirect: 'https://evil.example', lands: '/' },
    { redirect: '/\\evil.example', lands: '/' },
    { redirect: '/change-password', lands: '/change-password' },
  ];
  for (const { redirect, lands } of cases) {
    session.state.signedIn = false;
    await page.goto(`/sign-in?redirect=${encodeURIComponent(redirect)}`);
    await signIn(page);
    await expectAt(page, lands);
  }
});

test('registration link and page only when enabled', async ({ page }) => {
  const options = { registration: false };
  const session = sessionAfter('POST /api/auth/register');
  const api = await mockApi(page, {
    ...session.overrides,
    'GET /api/auth/options': () => ({ status: 200, json: { registration: options.registration, oidc: null } }),
  });

  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create account' })).toHaveCount(0);
  await page.goto('/register');
  await expectAt(page, '/sign-in');

  options.registration = true;
  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Create account' }).click();
  await expectAt(page, '/register');
  // The URL changes before the sign-in form leaves; fill the register form only.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create an account');
  await page.getByLabel('Username', { exact: true }).fill('testperson.beta');
  await page.getByLabel('Name', { exact: true }).fill('Testperson Beta');
  await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
  await page.getByRole('button', { name: 'Create account' }).click();

  await expectAt(page, '/');
  expect(api.writes.map(({ path, body }) => ({ path, body }))).toEqual([
    {
      path: '/api/auth/register',
      body: { username: 'testperson.beta', displayName: 'Testperson Beta', password: 'correct horse battery' },
    },
  ]);
});

test('OIDC button only when configured and shows the label', async ({ page }) => {
  const options: { oidc: { label: string } | null } = { oidc: null };
  await mockApi(page, {
    'GET /api/auth/me': () => signedOut,
    'GET /api/auth/options': () => ({ status: 200, json: { registration: false, oidc: options.oidc } }),
  });

  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Sign in with/ })).toHaveCount(0);

  options.oidc = { label: 'Example ID' };
  await page.goto('/sign-in');
  const oidc = page.getByRole('link', { name: 'Sign in with Example ID' });
  await expect(oidc).toBeVisible();
  await expect(oidc).toHaveAttribute('href', '/api/auth/oidc/start');
});

for (const screen of [
  { path: '/setup', read: 'GET /api/setup', recovered: { needed: true }, title: 'Create the first admin account' },
  { path: '/register', read: 'GET /api/auth/options', recovered: { registration: true, oidc: null }, title: 'Create an account' },
  { path: '/change-password', read: 'GET /api/auth/me', recovered: fixtureMe, title: 'Change password' },
]) {
  test(`${screen.path} shows a load failure with a retry`, async ({ page }) => {
    const server = { failing: true };
    await mockApi(page, {
      [screen.read]: () => (server.failing ? { status: 500, json: { error: 'internalError' } } : { status: 200, json: screen.recovered }),
    });
    await page.goto(screen.path);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Fylgja could not load');
    await expect(page.getByRole('alert')).toHaveText(messageFor('internalError'));

    server.failing = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(screen.title);
    await expectAt(page, screen.path);
  });
}

test('OIDC error from callback is shown', async ({ page }) => {
  const session = { signedIn: false };
  await mockApi(page, { 'GET /api/auth/me': () => (session.signedIn ? { status: 200, json: fixtureMe } : signedOut) });

  await page.goto('/?error=oidcRejected');
  await expectAt(page, '/sign-in?error=oidcRejected');
  await expect(page.getByRole('alert')).toHaveText(messageFor('oidcRejected'));

  session.signedIn = true;
  await page.goto('/?error=identityInUse');
  await expect(page.getByRole('alert')).toHaveText(messageFor('identityInUse'));
  await expectAt(page, '/');
});

test('the sign-in screen shows the brand mark beside the name', async ({ page }) => {
  await mockApi(page, { 'GET /api/auth/me': () => signedOut });
  await page.goto('/sign-in');
  await expect(page.getByText('Fylgja', { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="brand-mark"]')).toBeVisible();
  await expect(page.locator('[data-slot="brand-mark"] path')).toHaveAttribute('d', brandMarkPath);
});
