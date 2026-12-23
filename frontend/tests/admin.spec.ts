import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import {
  type AdminUser,
  fixtureAdminSettings,
  fixtureMe,
  fixtureMemberMe,
  fixturePreferences,
  fixtureUser,
  fixtureUsers,
} from './support/fixtures';
import { adminSettingsApi, type MockApi, type MockedApi, type MockReply, mockApi } from './support/mock-api';

// The admin pages: who reaches them, the instance settings and the user
// administration, against the mocked API.

const asMember: Partial<MockApi> = { 'GET /api/auth/me': () => ({ status: 200, json: fixtureMemberMe }) };

const accountMenu = (page: Page) => page.getByRole('button', { name: `Account menu for ${fixtureUser.displayName}` });

async function expectNotFound(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found');
}

function adminRequests(api: MockedApi, requested: readonly string[]): readonly string[] {
  return [...api.writes.map(({ path }) => path), ...requested].filter((path) => path.startsWith('/api/admin/'));
}

/** Records the path of every API read the page makes. */
function recordReads(page: Page): string[] {
  const reads: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) reads.push(pathname);
  });
  return reads;
}

test.describe('access', () => {
  test('a member has no Administration in the account menu', async ({ page }) => {
    await mockApi(page, asMember);
    await page.goto('/settings/profile');
    await accountMenu(page).click();
    await expect(page.getByRole('menuitem', { name: 'Site settings' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0);
  });

  for (const path of ['/admin', '/admin/instance', '/admin/users']) {
    test(`a member opening ${path} gets the not-found page and no admin request`, async ({ page }) => {
      const reads = recordReads(page);
      const api = await mockApi(page, asMember);
      await page.goto(path);
      await expectNotFound(page);
      expect(adminRequests(api, reads)).toEqual([]);
    });
  }

  test('a member whose first read of the user fails still gets the not-found page and no admin request', async ({ page }) => {
    const reads = recordReads(page);
    let failed = false;
    const api = await mockApi(page, {
      'GET /api/auth/me': () => {
        if (failed) return { status: 200, json: fixtureMemberMe };
        failed = true;
        return { status: 400, json: { error: 'invalidRequest' } };
      },
    });
    await page.goto('/admin/users');
    await expectNotFound(page);
    expect(adminRequests(api, reads)).toEqual([]);
  });

  test('an admin opens Administration from the account menu on the instance settings', async ({ page }) => {
    await mockApi(page);
    await page.goto('/settings/profile');
    await accountMenu(page).click();
    await page.getByRole('menuitem', { name: 'Administration' }).click();
    await expect(page).toHaveURL(/\/admin\/instance$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Administration');
    await expect(page.getByRole('tab', { name: 'Instance settings' })).toHaveAttribute('aria-selected', 'true');
  });

  test('/admin opens the instance settings', async ({ page }) => {
    await mockApi(page);
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin\/instance$/);
  });

  test('an admin whose rights end mid-session gets the not-found page at the next admin answer', async ({ page }) => {
    let admin = true;
    await mockApi(page, {
      'GET /api/auth/me': () => ({ status: 200, json: admin ? { ...fixtureMemberMe, user: fixtureUser } : fixtureMemberMe }),
      'GET /api/admin/users': () => {
        admin = false;
        return { status: 403, json: { error: 'adminRequired' } };
      },
    });
    await page.goto('/admin/users');
    await expectNotFound(page);
  });
});

const settingsWrites = (api: MockedApi) => api.writes.filter(({ path }) => path === '/api/admin/settings').map(({ body }) => body);

const card = (page: Page, name: string) => page.getByRole('region', { name });

async function openInstanceSettings(page: Page) {
  await page.goto('/admin/instance');
  await expect(page.getByRole('heading', { name: 'Bank access' })).toBeVisible();
}

const storedOidc = { issuer: 'https://id.example.test/', clientId: 'fylgja', label: 'Example ID', clientSecretSet: true };

test.describe('instance settings', () => {
  test('saves the FinTS product ID', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi({ productId: null }).handlers);
    await openInstanceSettings(page);
    const bank = card(page, 'Bank access');
    await bank.getByLabel('FinTS product ID').fill(' FT-Test_123 ');
    await bank.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => settingsWrites(api)).toEqual([{ productId: 'FT-Test_123' }]);
    await expect(bank.getByLabel('FinTS product ID')).toHaveValue('FT-Test_123');
    await expect(bank.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('refuses a product ID the bank would not accept without sending it', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi().handlers);
    await openInstanceSettings(page);
    const bank = card(page, 'Bank access');
    await bank.getByLabel('FinTS product ID').fill('not valid!');
    await bank.getByRole('button', { name: 'Save' }).click();
    await expect(bank.getByText('Use 1 to 25 letters, digits, _ or -.')).toBeVisible();
    expect(settingsWrites(api)).toEqual([]);
  });

  test('switching registration on saves it', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi().handlers);
    await openInstanceSettings(page);
    const control = page.getByRole('switch', { name: 'Open registration' });
    await control.click();
    await expect(control).toBeChecked();
    await expect.poll(() => settingsWrites(api)).toEqual([{ registrationOpen: true }]);
    await page.waitForTimeout(200);
    await expect(control).toBeChecked();
  });

  test('a failed registration save turns the switch back and says why', async ({ page }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mockApi(
      page,
      adminSettingsApi({}, async () => {
        await held;
        return { status: 500, json: { error: 'settingsWriteFailed' } };
      }).handlers,
    );
    await openInstanceSettings(page);
    const control = page.getByRole('switch', { name: 'Open registration' });
    await control.click();
    await expect(control).toBeChecked();
    release();
    await expect(control).not.toBeChecked();
    await expect(card(page, 'Registration').getByRole('alert')).toHaveText(messageFor('settingsWriteFailed'));
  });

  test('the forecast model is switched off, and a failed save turns the switch back and says why', async ({ page }) => {
    let failing = false;
    const api = await mockApi(
      page,
      adminSettingsApi({}, () => (failing ? { status: 500, json: { error: 'settingsWriteFailed' } } : { status: 204 })).handlers,
    );
    await openInstanceSettings(page);
    const control = card(page, 'Forecast').getByRole('switch', { name: 'Forecast with the Chronos model' });
    await expect(control).toBeChecked();
    await expect(control).toHaveAccessibleDescription('Needs about 700 MB of free memory while it runs. Without it, Fylgja uses averages.');
    await control.click();
    await expect(control).not.toBeChecked();
    await expect.poll(() => settingsWrites(api)).toEqual([{ forecastModel: false }]);

    failing = true;
    await control.click();
    await expect(card(page, 'Forecast').getByRole('alert')).toHaveText(messageFor('settingsWriteFailed'));
    await expect(control).not.toBeChecked();
  });

  test('shows the redirect URI to register with the provider', async ({ page }) => {
    await mockApi(page, adminSettingsApi().handlers);
    await openInstanceSettings(page);
    await expect(card(page, 'Single sign-on').getByText('https://finance.example.test/api/auth/oidc/callback')).toBeVisible();
  });

  test('the first single sign-on save needs the client secret and sends all four fields', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi().handlers);
    await openInstanceSettings(page);
    const sso = card(page, 'Single sign-on');
    await sso.getByLabel('Issuer URL').fill('https://id.example.test');
    await sso.getByLabel('Client ID').fill('fylgja');
    await sso.getByLabel('Provider name').fill('Example ID');
    await sso.getByRole('button', { name: 'Save' }).click();
    await expect(sso.getByText('Enter the client secret.')).toBeVisible();
    expect(settingsWrites(api)).toEqual([]);
    await sso.getByLabel('Client secret').fill('fixture-client-secret');
    await sso.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => settingsWrites(api))
      .toEqual([
        {
          oidc: {
            issuer: 'https://id.example.test',
            clientId: 'fylgja',
            clientSecret: 'fixture-client-secret',
            label: 'Example ID',
          },
        },
      ]);
    await expect(sso.getByLabel('Client secret')).toHaveValue('');
    await expect(sso.getByRole('button', { name: 'Turn off' })).toBeVisible();
  });

  test('a later save keeps the saved secret when the issuer and client ID stay', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi({ oidc: storedOidc }).handlers);
    await openInstanceSettings(page);
    const sso = card(page, 'Single sign-on');
    await expect(sso.getByLabel('Issuer URL')).toHaveValue(storedOidc.issuer);
    await expect(sso.getByLabel('Client secret')).toHaveValue('');
    await expect(sso.getByText('Leave empty to keep the saved secret.')).toBeVisible();
    await sso.getByLabel('Provider name').fill('Example Login');
    await sso.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => settingsWrites(api))
      .toEqual([{ oidc: { issuer: storedOidc.issuer, clientId: storedOidc.clientId, label: 'Example Login' } }]);
  });

  for (const { name, initial, edit } of [
    { name: 'a changed client ID', initial: storedOidc, edit: { label: 'Client ID', value: 'other-client' } },
    { name: 'a changed issuer', initial: storedOidc, edit: { label: 'Issuer URL', value: 'https://login.example.test' } },
    { name: 'a secret the server can no longer open', initial: { ...storedOidc, clientSecretSet: false }, edit: undefined },
  ]) {
    test(`${name} needs the client secret again`, async ({ page }) => {
      const api = await mockApi(page, adminSettingsApi({ oidc: initial }).handlers);
      await openInstanceSettings(page);
      const sso = card(page, 'Single sign-on');
      if (edit !== undefined) await sso.getByLabel(edit.label).fill(edit.value);
      else await sso.getByLabel('Provider name').fill('Example Login');
      await expect(sso.getByText('Leave empty to keep the saved secret.')).toHaveCount(0);
      await sso.getByRole('button', { name: 'Save' }).click();
      await expect(sso.getByText('Enter the client secret.')).toBeVisible();
      expect(settingsWrites(api)).toEqual([]);
    });
  }

  test('refuses an issuer that is not an https address', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi({ oidc: storedOidc }).handlers);
    await openInstanceSettings(page);
    const sso = card(page, 'Single sign-on');
    await sso.getByLabel('Issuer URL').fill('http://id.example.test');
    await sso.getByLabel('Client secret').fill('fixture-client-secret');
    await sso.getByRole('button', { name: 'Save' }).click();
    await expect(sso.getByText('Enter the issuer as an https:// address without a query or #fragment.')).toBeVisible();
    expect(settingsWrites(api)).toEqual([]);
  });

  test('says when the provider cannot be read at the issuer', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ oidc: storedOidc }, () => ({ status: 400, json: { error: 'oidcDiscoveryFailed' } })).handlers);
    await openInstanceSettings(page);
    const sso = card(page, 'Single sign-on');
    await sso.getByLabel('Provider name').fill('Example Login');
    await sso.getByRole('button', { name: 'Save' }).click();
    await expect(sso.getByRole('alert')).toHaveText("Fylgja could not read the provider's settings at this issuer URL. Check the URL.");
    await expect(sso.getByLabel('Provider name')).toHaveValue('Example Login');
  });

  test('turning single sign-on off asks first', async ({ page }) => {
    const api = await mockApi(page, adminSettingsApi({ oidc: storedOidc }).handlers);
    await openInstanceSettings(page);
    await card(page, 'Single sign-on').getByRole('button', { name: 'Turn off' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Turn off single sign-on?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(settingsWrites(api)).toEqual([]);
    await card(page, 'Single sign-on').getByRole('button', { name: 'Turn off' }).click();
    await dialog.getByRole('button', { name: 'Turn off' }).click();
    await expect.poll(() => settingsWrites(api)).toEqual([{ oidc: null }]);
    await expect(dialog).toHaveCount(0);
    await expect(card(page, 'Single sign-on').getByLabel('Issuer URL')).toHaveValue('');
    await expect(page.getByRole('heading', { name: 'Single sign-on' })).toBeFocused();
  });

  test('without a public URL single sign-on shows what is missing instead of the fields', async ({ page }) => {
    await mockApi(page, adminSettingsApi({ publicUrl: null }).handlers);
    await openInstanceSettings(page);
    const sso = card(page, 'Single sign-on');
    await expect(sso.getByText(messageFor('publicUrlMissing'))).toBeVisible();
    await expect(sso.getByLabel('Issuer URL')).toHaveCount(0);
  });

  test('a failed load offers to try again', async ({ page }) => {
    let fail = true;
    await mockApi(page, {
      'GET /api/admin/settings': () =>
        fail ? { status: 400, json: { error: 'invalidRequest' } } : { status: 200, json: fixtureAdminSettings },
    });
    await page.goto('/admin/instance');
    await expect(page.getByText('Instance settings could not be loaded')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Bank access' })).toBeVisible();
  });
});

// Users the mock keeps: each action changes what the next list read answers.
function usersMock(answer: (path: string) => MockReply | undefined = () => undefined) {
  let users: AdminUser[] = fixtureUsers.map((user) => ({ ...user }));
  let me = fixtureMe;
  const change = (id: string | undefined, update: Partial<AdminUser>) => {
    users = users.map((user) => (user.id === id ? { ...user, ...update } : user));
  };
  const write =
    (apply: (request: { params: Record<string, string>; body: unknown }) => void): MockApi[string] =>
    (request) => {
      const refused = answer(request.path);
      if (refused !== undefined) return refused;
      apply(request);
      return { status: 204 };
    };
  const overrides: Partial<MockApi> = {
    'GET /api/auth/me': () => ({ status: 200, json: me }),
    'GET /api/admin/users': () => ({ status: 200, json: { users } }),
    'POST /api/admin/users/:id/admin': write(({ params, body }) => {
      const admin = (body as { admin: boolean }).admin;
      change(params.id, { isAdmin: admin });
      if (params.id === fixtureUser.id) me = { ...me, user: { ...me.user, isAdmin: admin } };
    }),
    'POST /api/admin/users/:id/disable': write(({ params }) => change(params.id, { disabled: true })),
    'POST /api/admin/users/:id/enable': write(({ params }) => change(params.id, { disabled: false })),
    'POST /api/admin/users/:id/password-reset': ({ path, params }) => {
      const refused = answer(path);
      if (refused !== undefined) return refused;
      change(params.id, { hasPassword: true });
      return { status: 200, json: { temporaryPassword: 'tmp-Pa55word-fixture' } };
    },
    'DELETE /api/admin/users/:id': write(({ params }) => {
      users = users.filter(({ id }) => id !== params.id);
    }),
  };
  return overrides;
}

const [self, beta, gamma] = fixtureUsers as [AdminUser, AdminUser, AdminUser];

const userRow = (page: Page, user: AdminUser) => page.getByRole('listitem', { name: user.displayName });

async function openUsers(page: Page) {
  await page.goto('/admin/users');
  await expect(userRow(page, self)).toBeVisible();
}

async function chooseAction(page: Page, user: AdminUser, item: string) {
  await userRow(page, user)
    .getByRole('button', { name: `Actions for ${user.displayName}` })
    .click();
  await page.getByRole('menuitem', { name: item }).click();
}

const joined = (user: AdminUser) =>
  `Joined ${new Intl.DateTimeFormat(fixturePreferences.locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(user.createdAt))}`;

test.describe('users', () => {
  test('lists every user with their state, sign-in methods and join day', async ({ page }) => {
    await mockApi(page, usersMock());
    await openUsers(page);
    await expect(card(page, 'Users').getByRole('listitem')).toHaveCount(3);
    await expect(userRow(page, self)).toContainText('Admin');
    await expect(userRow(page, self)).toContainText('You');
    await expect(userRow(page, self)).toContainText(`${self.username}Password · ${joined(self)}`);
    await expect(userRow(page, beta)).toContainText(`${beta.username}Password and single sign-on · ${joined(beta)}`);
    await expect(userRow(page, gamma)).toContainText('Disabled');
    await expect(userRow(page, gamma)).toContainText(`${gamma.username}Single sign-on · ${joined(gamma)}`);
  });

  const actions = [
    {
      user: beta,
      item: 'Make admin',
      confirm: 'Make admin',
      method: 'POST',
      path: `/api/admin/users/${beta.id}/admin`,
      body: { admin: true },
      after: 'Admin',
    },
    {
      user: beta,
      item: 'Disable',
      confirm: 'Disable',
      method: 'POST',
      path: `/api/admin/users/${beta.id}/disable`,
      body: undefined,
      after: 'Disabled',
    },
    {
      user: gamma,
      item: 'Enable',
      confirm: 'Enable',
      method: 'POST',
      path: `/api/admin/users/${gamma.id}/enable`,
      body: undefined,
      after: undefined,
    },
  ] as const;

  for (const { user, item, confirm, method, path, body, after } of actions) {
    test(`${item} asks first, then changes ${user.displayName}`, async ({ page }) => {
      const api = await mockApi(page, usersMock());
      await openUsers(page);
      await chooseAction(page, user, item);
      const dialog = page.getByRole('alertdialog');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      expect(api.writes).toEqual([]);
      await expect(userRow(page, user).getByRole('button', { name: `Actions for ${user.displayName}` })).toBeFocused();
      await chooseAction(page, user, item);
      await dialog.getByRole('button', { name: confirm }).click();
      await expect(dialog).toHaveCount(0);
      expect(api.writes.map((write) => [write.method, write.path, write.body])).toEqual([[method, path, body]]);
      if (after === undefined) await expect(userRow(page, user)).not.toContainText('Disabled');
      else await expect(userRow(page, user).getByText(after, { exact: true })).toBeVisible();
    });
  }

  test('removing admin rights from another admin asks first and keeps the page', async ({ page }) => {
    const api = await mockApi(page, {
      ...usersMock(),
      'GET /api/admin/users': () => ({ status: 200, json: { users: [self, { ...beta, isAdmin: true }, gamma] } }),
    });
    await openUsers(page);
    await chooseAction(page, beta, 'Remove admin rights');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove admin rights' }).click();
    await expect
      .poll(() => api.writes.map(({ path, body }) => [path, body]))
      .toEqual([[`/api/admin/users/${beta.id}/admin`, { admin: false }]]);
    await expect(page).toHaveURL(/\/admin\/users$/);
  });

  test('deleting a user asks first and takes the row away', async ({ page }) => {
    const api = await mockApi(page, usersMock());
    await openUsers(page);
    await chooseAction(page, beta, 'Delete user');
    const dialog = page.getByRole('alertdialog', { name: `Delete ${beta.displayName}?` });
    await expect(dialog).toContainText('This cannot be undone.');
    await dialog.getByRole('button', { name: 'Delete user' }).click();
    await expect(userRow(page, beta)).toHaveCount(0);
    expect(api.writes.map(({ method, path }) => [method, path])).toEqual([['DELETE', `/api/admin/users/${beta.id}`]]);
    await expect(page.getByRole('heading', { name: 'Users' })).toBeFocused();
  });

  test('a delete refused while a bank syncs says so and shows the user as the server left them', async ({ page }) => {
    const users = usersMock();
    await mockApi(page, {
      ...users,
      // The server disables a user before it deletes them, and a refusal after that leaves them disabled.
      'DELETE /api/admin/users/:id': async (request) => {
        await users['POST /api/admin/users/:id/disable']?.(request);
        return { status: 409, json: { error: 'syncRunning' } };
      },
    });
    await openUsers(page);
    await chooseAction(page, beta, 'Delete user');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Delete user' }).click();
    await expect(dialog.getByRole('alert')).toHaveText("One of this user's banks is syncing right now. Try again when it has finished.");
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(userRow(page, beta)).toContainText('Disabled');
  });

  test('a refused action shows why', async ({ page }) => {
    await mockApi(
      page,
      usersMock(() => ({ status: 409, json: { error: 'lastAdmin' } })),
    );
    await openUsers(page);
    await chooseAction(page, beta, 'Disable');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: 'Disable' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(messageFor('lastAdmin'));
  });

  test('your own row offers only removing your admin rights, which leaves Administration', async ({ page }) => {
    const api = await mockApi(page, usersMock());
    await openUsers(page);
    await userRow(page, self)
      .getByRole('button', { name: `Actions for ${self.displayName}` })
      .click();
    await expect(page.getByRole('menuitem')).toHaveText(['Remove admin rights']);
    await page.getByRole('menuitem', { name: 'Remove admin rights' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove your admin rights?' });
    await dialog.getByRole('button', { name: 'Remove admin rights' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
    expect(api.writes.map(({ path, body }) => [path, body])).toEqual([[`/api/admin/users/${self.id}/admin`, { admin: false }]]);
    await accountMenu(page).click();
    await expect(page.getByRole('menuitem', { name: 'Site settings' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Administration' })).toHaveCount(0);
  });

  test('a password reset shows the temporary password once', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const temporaryPassword = 'tmp-Pa55word-fixture';
    const api = await mockApi(page, usersMock());
    await openUsers(page);
    await chooseAction(page, beta, 'Reset password');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('signed out everywhere');
    await dialog.getByRole('button', { name: 'Reset password' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Temporary password' })).toHaveValue(temporaryPassword);
    expect(api.writes.map(({ path }) => path)).toEqual([`/api/admin/users/${beta.id}/password-reset`]);
    await dialog.getByRole('button', { name: 'Copy temporary password' }).click();
    await expect(dialog.getByRole('button', { name: 'Copy temporary password' })).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(temporaryPassword);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.content()).not.toContain(temporaryPassword);
    await chooseAction(page, beta, 'Reset password');
    await expect(dialog.getByRole('textbox', { name: 'Temporary password' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Reset password' })).toBeVisible();
  });

  test('a password reset for a user who signs in only through single sign-on gives them a password', async ({ page }) => {
    await mockApi(page, usersMock());
    await openUsers(page);
    await chooseAction(page, gamma, 'Reset password');
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('This sets a temporary password and signs them out everywhere.');
    await dialog.getByRole('button', { name: 'Reset password' }).click();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(userRow(page, gamma)).toContainText('Password and single sign-on');
  });

  test('a failed load offers to try again', async ({ page }) => {
    let fail = true;
    await mockApi(page, {
      'GET /api/admin/users': () =>
        fail ? { status: 400, json: { error: 'invalidRequest' } } : { status: 200, json: { users: [...fixtureUsers] } },
    });
    await page.goto('/admin/users');
    await expect(page.getByText('Users could not be loaded')).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(userRow(page, self)).toBeVisible();
  });
});
