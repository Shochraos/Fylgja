import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { type BankListed, bankApi } from './support/bank-api';
import { type BankLogin, fixtureListing, fixtureLogin, fixtureLoginLabel } from './support/fixtures';
import { type MockApi, type MockRequest, mockApi } from './support/mock-api';

// Choose accounts: a fresh listing each time the dialog opens, progress while
// it runs, then what ING listed with a checkbox per entry. Checking tracks the
// entry; unchecking a tracked one asks first and names what goes.

const loginId = fixtureLogin('synced').id;
const trackedAccount = fixtureLogin('synced').accounts[0];

const writesOf = (writes: readonly MockRequest[]) => writes.map(({ method, path, body }) => [method, path, body]);

async function mockBank(page: Page, login: BankLogin, listing: readonly BankListed[] = fixtureListing, overrides: Partial<MockApi> = {}) {
  const bank = bankApi([login], { [login.id]: listing });
  const api = await mockApi(page, { ...bank.handlers, ...overrides });
  return { bank, api };
}

async function openBanks(page: Page) {
  await page.goto('/settings/banks');
  await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeVisible();
}

const loginRow = (page: Page) => page.getByRole('listitem', { name: fixtureLoginLabel, exact: true });
const chooseDialog = (page: Page) => page.getByRole('dialog', { name: 'Choose accounts' });
const entry = (page: Page, title: string) => chooseDialog(page).getByRole('listitem', { name: title, exact: true });

test('Choose accounts starts a listing, shows progress while it runs, then lists what ING offers', async ({ page }) => {
  const { bank, api } = await mockBank(page, fixtureLogin('noItems'));
  await openBanks(page);

  await loginRow(page).getByRole('button', { name: 'Choose accounts' }).click();
  const dialog = chooseDialog(page);
  await expect(dialog.getByRole('status')).toContainText('Asking ING for your accounts');
  expect(writesOf(api.writes)).toEqual([['POST', `/api/bank-logins/${loginId}/listing`, undefined]]);

  await bank.finishRun(loginId);
  await expect(entry(page, 'DE02 1203 0000 0000 2020 51')).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole('status')).toHaveCount(0);

  const savings = entry(page, 'DE02 1203 0000 0000 2020 51');
  await expect(savings.getByRole('checkbox')).not.toBeChecked();
  await expect(savings.getByRole('checkbox')).toBeEnabled();
  await expect(savings).toContainText('Savings');
  // A kind to choose only where ING gave none.
  await expect(savings.getByRole('combobox', { name: 'Kind' })).toHaveCount(0);
  await expect(entry(page, 'DE89 3704 0044 0532 0130 00').getByRole('combobox', { name: 'Kind' })).toBeVisible();

  const card = entry(page, 'DE12 5001 0517 0648 4898 90');
  await expect(card.getByRole('checkbox')).toBeDisabled();
  await expect(card.getByText("Fylgja can't read this account yet.", { exact: true })).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveCount(0);

  await expect(entry(page, 'Depot 5550001234').getByRole('checkbox')).toBeEnabled();
});

test('checking an entry tracks it: an account with its name and the kind ING did not give, a depot by its number', async ({ page }) => {
  const { bank, api } = await mockBank(page, fixtureLogin('noItems'));
  await openBanks(page);
  await loginRow(page).getByRole('button', { name: 'Choose accounts' }).click();
  await bank.finishRun(loginId);

  // Without a kind the account is not sent.
  const current = entry(page, 'DE89 3704 0044 0532 0130 00');
  await expect(current).toBeVisible({ timeout: 10_000 });
  await current.getByRole('checkbox').click();
  await expect(current.getByText(messageFor('kindRequired'), { exact: true })).toBeVisible();
  await expect(current.getByRole('checkbox')).not.toBeChecked();
  expect(api.writes.map(({ path }) => path)).toEqual([`/api/bank-logins/${loginId}/listing`]);

  await current.getByRole('combobox', { name: 'Kind' }).click();
  await page.getByRole('option', { name: 'Checking' }).click();
  await current.getByRole('textbox', { name: 'Name (optional)' }).fill('Alpha Everyday');
  await current.getByRole('checkbox').click();
  // Once tracked, the entry shows the name it was given.
  await expect(entry(page, 'Alpha Everyday').getByRole('checkbox')).toBeChecked();

  // An empty name sends the name the field suggests.
  const savings = entry(page, 'DE02 1203 0000 0000 2020 51');
  await expect(savings.getByRole('textbox', { name: 'Name (optional)' })).toHaveAttribute('placeholder', 'Savings account ···2051');
  await savings.getByRole('checkbox').click();
  await expect(entry(page, 'Savings account ···2051').getByRole('checkbox')).toBeChecked();

  await entry(page, 'Depot 5550001234').getByRole('checkbox').click();
  await expect(entry(page, 'Depot ···1234').getByRole('checkbox')).toBeChecked();

  expect(writesOf(api.writes).slice(1)).toEqual([
    ['POST', `/api/bank-logins/${loginId}/accounts`, { iban: 'DE89370400440532013000', displayName: 'Alpha Everyday', kind: 'checking' }],
    ['POST', `/api/bank-logins/${loginId}/accounts`, { iban: 'DE02120300000000202051', displayName: 'Savings account ···2051' }],
    ['POST', `/api/bank-logins/${loginId}/depots`, { depotNumber: '5550001234', displayName: 'Depot ···1234' }],
  ]);
  // The row behind the dialog counts what is tracked now.
  await chooseDialog(page).getByRole('button', { name: 'Done' }).click();
  await expect(loginRow(page)).toContainText('2 accounts');
  await expect(loginRow(page)).toContainText('1 depot');
});

test('a refused track shows the reason in the entry and leaves it unchecked', async ({ page }) => {
  const { bank } = await mockBank(page, fixtureLogin('noItems'), fixtureListing, {
    'POST /api/bank-logins/:id/accounts': () => ({ status: 409, json: { error: 'trackLimitReached' } }),
  });
  await openBanks(page);
  await loginRow(page).getByRole('button', { name: 'Choose accounts' }).click();
  await bank.finishRun(loginId);

  const savings = entry(page, 'DE02 1203 0000 0000 2020 51');
  await expect(savings).toBeVisible({ timeout: 10_000 });
  await savings.getByRole('checkbox').click();
  await expect(savings.getByText(messageFor('trackLimitReached'))).toBeVisible();
  await expect(savings.getByRole('checkbox')).not.toBeChecked();
});

test('unchecking a tracked account asks first, names what goes, then removes it', async ({ page }) => {
  const depot = { id: '8f6a7b8c-9d0e-4f1a-8b2c-4d5e6f7a8b9c', displayName: 'Alpha Depot', depotNumber: '5550001234' };
  const login = { ...fixtureLogin('synced'), depots: [{ ...depot, through: null, lastResult: null, lastReason: null }] };
  const { bank, api } = await mockBank(page, login);
  await openBanks(page);
  await page.getByRole('button', { name: `More actions for ${fixtureLoginLabel}` }).click();
  await page.getByRole('menuitem', { name: 'Choose accounts' }).click();
  await bank.finishRun(loginId);

  const account = entry(page, trackedAccount?.displayName ?? '');
  await expect(account.getByRole('checkbox')).toBeChecked({ timeout: 10_000 });
  await account.getByRole('checkbox').click();
  const confirm = page.getByRole('alertdialog', { name: `Stop tracking ${trackedAccount?.displayName}?` });
  await expect(confirm).toContainText('last owner');
  await expect(confirm).toContainText('history');
  await expect(confirm).toContainText('co-owns');
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();
  await expect(account.getByRole('checkbox')).toBeChecked();
  await expect(account.getByRole('checkbox')).toBeFocused();

  await account.getByRole('checkbox').click();
  await confirm.getByRole('button', { name: 'Stop tracking' }).click();
  await expect(confirm).toBeHidden();
  await expect(entry(page, 'DE89 3704 0044 0532 0130 00').getByRole('checkbox')).not.toBeChecked();

  await entry(page, 'Alpha Depot').getByRole('checkbox').click();
  const depotConfirm = page.getByRole('alertdialog', { name: 'Stop tracking Alpha Depot?' });
  await expect(depotConfirm).toContainText('snapshots');
  await depotConfirm.getByRole('button', { name: 'Stop tracking' }).click();
  await expect(entry(page, 'Depot 5550001234').getByRole('checkbox')).not.toBeChecked();

  expect(writesOf(api.writes).slice(1)).toEqual([
    ['DELETE', `/api/accounts/${trackedAccount?.id}`, undefined],
    ['DELETE', `/api/depots/${depot.id}`, undefined],
  ]);
});

test('an entry tracked through another bank login stays checked and cannot be changed here', async ({ page }) => {
  const listing = fixtureListing.map((listed) => (listed.position === 2 ? { ...listed, trackedElsewhere: true } : listed));
  const { bank } = await mockBank(page, fixtureLogin('noItems'), listing);
  await openBanks(page);
  await loginRow(page).getByRole('button', { name: 'Choose accounts' }).click();
  await bank.finishRun(loginId);

  const savings = entry(page, 'DE02 1203 0000 0000 2020 51');
  await expect(savings.getByRole('checkbox')).toBeChecked({ timeout: 10_000 });
  await expect(savings.getByRole('checkbox')).toBeDisabled();
  await expect(savings.getByText('Tracked through another bank login.', { exact: true })).toBeVisible();
});

test('a listing that did not complete shows why, and Try again lists again', async ({ page }) => {
  const { bank, api } = await mockBank(page, fixtureLogin('noItems'));
  await openBanks(page);
  await loginRow(page).getByRole('button', { name: 'Choose accounts' }).click();
  await bank.finishRun(loginId, 'actionRequired');

  const dialog = chooseDialog(page);
  await expect(dialog.getByText('ING asked you to approve access', { exact: false })).toBeVisible({ timeout: 10_000 });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('status')).toContainText('Asking ING for your accounts');
  await bank.finishRun(loginId);
  await expect(entry(page, 'DE02 1203 0000 0000 2020 51')).toBeVisible({ timeout: 10_000 });
  expect(writesOf(api.writes)).toEqual([
    ['POST', `/api/bank-logins/${loginId}/listing`, undefined],
    ['POST', `/api/bank-logins/${loginId}/listing`, undefined],
  ]);
});

test('a failed listing start leaves the row once Sync now starts a run', async ({ page }) => {
  const { api } = await mockBank(page, fixtureLogin('synced'), fixtureListing, {
    'POST /api/bank-logins/:id/listing': () => ({ status: 500, json: { error: 'internalError' } }),
  });
  await openBanks(page);
  const row = loginRow(page);

  await row.getByRole('button', { name: `More actions for ${fixtureLoginLabel}` }).click();
  await page.getByRole('menuitem', { name: 'Choose accounts' }).click();
  await expect(row.getByRole('alert')).toHaveText(messageFor('internalError'));

  await row.getByRole('button', { name: 'Sync now' }).click();
  await expect(row.getByText('Syncing', { exact: true })).toBeVisible();
  await expect(row.getByRole('alert')).toHaveCount(0);
  expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual([
    `POST /api/bank-logins/${loginId}/listing`,
    `POST /api/bank-logins/${loginId}/sync`,
  ]);
});
