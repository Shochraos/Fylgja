import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import { bankApi } from './support/bank-api';
import {
  fixtureLogin,
  fixtureManualAccounts,
  fixtureManualBank,
  fixtureMe,
  type ManualAccount,
  type ManualBank,
  type MeResponse,
} from './support/fixtures';
import { createdManualId, manualApi } from './support/manual-api';
import { type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// Manual banks on the Banks and sync tab: rows after the bank logins, adding a
// bank with its accounts, updating balances typed in the user's locale, and
// renaming, changing and deleting banks and accounts.

const now = new Date('2026-12-15T10:00:00.000Z');
const today = '2026-12-15';
const [broker, savingsBox, cashTin, sharedPot] = fixtureManualAccounts as readonly [
  ManualAccount,
  ManualAccount,
  ManualAccount,
  ManualAccount,
];

/** A second account under no bank. */
const piggyBank: ManualAccount = {
  ...cashTin,
  id: '9a7b8c9d-0e1f-4a2b-8c3d-5e6f7a8b9c0d',
  displayName: 'Alpha Piggy Bank',
  currency: 'JPY',
};

const writesOf = (writes: readonly MockRequest[]) => writes.map(({ method, path, body }) => [method, path, body]);

interface Setup {
  readonly banks?: readonly ManualBank[];
  readonly accounts?: readonly ManualAccount[];
  readonly locale?: MeResponse['preferences']['locale'];
  readonly overrides?: Partial<MockApi>;
}

async function openBanks(
  page: Page,
  { banks = [fixtureManualBank], accounts = fixtureManualAccounts, locale, overrides = {} }: Setup = {},
) {
  await page.clock.setFixedTime(now);
  const manual = manualApi(banks, accounts);
  const me: MeResponse = locale === undefined ? fixtureMe : { ...fixtureMe, preferences: { ...fixtureMe.preferences, locale } };
  const api = await mockApi(page, {
    ...bankApi([fixtureLogin('synced')]).handlers,
    ...manual.handlers,
    'GET /api/auth/me': () => ({ status: 200, json: me }),
    ...overrides,
  });
  await page.goto('/settings/banks');
  await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeVisible();
  return { api, manual };
}

const card = (page: Page) => page.getByRole('region', { name: 'Bank connections' });
const row = (page: Page, name: string) => card(page).getByRole('listitem', { name, exact: true });
const shortDay = (day: string) =>
  new Intl.DateTimeFormat('en-DE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(day));

async function menuItem(page: Page, owner: Locator, label: string, item: string) {
  await owner.getByRole('button', { name: `More actions for ${label}` }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

async function chooseOption(page: Page, select: Locator, option: string) {
  await select.click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('manual banks follow the bank logins with the Manual badge, their accounts and newest day; shared accounts stay out', async ({
  page,
}) => {
  await openBanks(page);

  const items = card(page).getByRole('list').first().locator(':scope > li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Alpha Household Banking');

  const bank = row(page, fixtureManualBank.name);
  await expect(bank.getByText('Manual', { exact: true })).toBeVisible();
  await expect(bank).toContainText(`2 accounts · balances entered by hand on ${shortDay('2026-11-03')}`);
  await expect(bank.getByRole('button', { name: 'Update balances' })).toBeVisible();

  const unbanked = row(page, 'Accounts without a bank');
  await expect(unbanked).toContainText('1 account · no balances yet');
  await expect(card(page)).not.toContainText(sharedPot.displayName);

  const toggle = bank.getByRole('button', { name: `Accounts of ${fixtureManualBank.name}` });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const account = bank.getByRole('listitem', { name: broker.displayName });
  await expect(account).toContainText('Securities · EUR');
  await expect(account).toContainText(formatAmount('2431875', 'EUR', 'en-DE'));
  await expect(account).toContainText(`on ${shortDay('2026-11-03')}`);
});

test('Add manual bank sends the bank, then each of its accounts', async ({ page }) => {
  const { api } = await openBanks(page, { banks: [], accounts: [] });

  await card(page).getByRole('button', { name: 'Add manual bank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a manual bank' });
  await dialog.getByLabel('Bank name').fill('Testbank Broker');
  const first = dialog.getByRole('group', { name: 'Account 1' });
  await first.getByLabel('Account name').fill('Alpha Depot');
  await chooseOption(page, first.getByRole('combobox', { name: 'Kind' }), 'Securities');
  await expect(first.getByLabel('Currency')).toHaveValue('EUR');
  await dialog.getByRole('button', { name: 'Add another account' }).click();
  const second = dialog.getByRole('group', { name: 'Account 2' });
  await second.getByLabel('Account name').fill('Alpha Dollar Cash');
  await chooseOption(page, second.getByRole('combobox', { name: 'Kind' }), 'Cash');
  await second.getByLabel('Currency').fill('usd');
  await dialog.getByRole('button', { name: 'Add manual bank' }).click();
  await expect(dialog).toBeHidden();

  const bankId = createdManualId(1);
  expect(writesOf(api.writes)).toEqual([
    ['POST', '/api/manual-banks', { name: 'Testbank Broker' }],
    ['POST', '/api/manual-accounts', { bankId, displayName: 'Alpha Depot', kind: 'securities', currency: 'EUR' }],
    ['POST', '/api/manual-accounts', { bankId, displayName: 'Alpha Dollar Cash', kind: 'cash', currency: 'USD' }],
  ]);
  await expect(row(page, 'Testbank Broker')).toContainText('2 accounts · no balances yet');
});

test('when the second account fails, the bank stays and the dialog names the account that was not added', async ({ page }) => {
  let accountPosts = 0;
  let manualPost: MockHandler | undefined;
  const { api, manual } = await openBanks(page, {
    banks: [],
    accounts: [],
    overrides: {
      'POST /api/manual-accounts': async (request) => {
        accountPosts += 1;
        if (accountPosts === 2) return { status: 409, json: { error: 'manualLimitReached' } };
        return (await manualPost?.(request)) ?? { status: 500 };
      },
    },
  });
  manualPost = manual.handlers['POST /api/manual-accounts'];

  await card(page).getByRole('button', { name: 'Add manual bank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a manual bank' });
  await dialog.getByLabel('Bank name').fill('Testbank Broker');
  await dialog.getByRole('group', { name: 'Account 1' }).getByLabel('Account name').fill('Alpha Depot');
  await dialog.getByRole('button', { name: 'Add another account' }).click();
  await dialog.getByRole('group', { name: 'Account 2' }).getByLabel('Account name').fill('Alpha Dollar Cash');
  await dialog.getByRole('button', { name: 'Add manual bank' }).click();

  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText('Testbank Broker was added, but not this account: Alpha Dollar Cash.');
  await expect(alert).toContainText(messageFor('manualLimitReached'));
  // Behind the dialog the bank is there with the account that was added.
  expect(manual.banks().map(({ name }) => name)).toEqual(['Testbank Broker']);
  expect(manual.accounts().map(({ displayName }) => displayName)).toEqual(['Alpha Depot']);
  // The added account leaves the form; the one that failed keeps its values.
  await expect(dialog.getByRole('group', { name: /^Account \d+$/ })).toHaveCount(1);
  await expect(dialog.getByLabel('Account name')).toHaveValue('Alpha Dollar Cash');

  await dialog.getByRole('button', { name: 'Add accounts' }).click();
  await expect(dialog).toBeHidden();
  const bankId = createdManualId(1);
  expect(writesOf(api.writes).map(([method, path]) => `${method} ${path}`)).toEqual([
    'POST /api/manual-banks',
    'POST /api/manual-accounts',
    'POST /api/manual-accounts',
    'POST /api/manual-accounts',
  ]);
  expect(api.writes.at(-1)?.body).toEqual({ bankId, displayName: 'Alpha Dollar Cash', kind: 'checking', currency: 'EUR' });
  await expect(row(page, 'Testbank Broker')).toContainText('2 accounts');
});

test('Update balances saves the bank in one request, with paid-in only for securities', async ({ page }) => {
  const { api } = await openBanks(page);

  await row(page, fixtureManualBank.name).getByRole('button', { name: 'Update balances' }).click();
  const dialog = page.getByRole('dialog', { name: 'Update balances' });
  await expect(dialog.getByLabel('Day')).toHaveValue(today);
  await expect(dialog.getByLabel('Day')).toHaveAttribute('max', today);
  // en-DE writes euro amounts as €1,234.56.
  await dialog.getByLabel(broker.displayName, { exact: true }).fill('25,100.5');
  await dialog.getByLabel(`Paid in for ${broker.displayName}`).fill('20,500');
  await dialog.getByLabel(savingsBox.displayName, { exact: true }).fill('5,000');
  await expect(dialog.getByLabel(`Paid in for ${savingsBox.displayName}`)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save balances' }).click();
  await expect(dialog).toBeHidden();

  expect(writesOf(api.writes)).toEqual([
    [
      'PUT',
      `/api/manual-banks/${fixtureManualBank.id}/balances`,
      {
        day: today,
        entries: [
          { accountId: broker.id, amountMinor: '2510050', paidInMinor: '2050000' },
          { accountId: savingsBox.id, amountMinor: '500000' },
        ],
      },
    ],
  ]);
  await expect(row(page, fixtureManualBank.name)).toContainText(`balances entered by hand on ${shortDay(today)}`);
});

test('Update balances leaves out an empty account and refuses a future day in the browser', async ({ page }) => {
  const { api } = await openBanks(page);

  await row(page, fixtureManualBank.name).getByRole('button', { name: 'Update balances' }).click();
  const dialog = page.getByRole('dialog', { name: 'Update balances' });
  await dialog.getByLabel('Day').fill('2026-12-16');
  await dialog.getByLabel(savingsBox.displayName, { exact: true }).fill('4,200.00');
  await dialog.getByRole('button', { name: 'Save balances' }).click();
  await expect(dialog.getByText('Choose today or an earlier day.', { exact: true })).toBeVisible();
  expect(api.writes).toHaveLength(0);

  await dialog.getByLabel('Day').fill('2026-12-01');
  await dialog.getByRole('button', { name: 'Save balances' }).click();
  await expect(dialog).toBeHidden();
  expect(writesOf(api.writes)).toEqual([
    [
      'PUT',
      `/api/manual-banks/${fixtureManualBank.id}/balances`,
      { day: '2026-12-01', entries: [{ accountId: savingsBox.id, amountMinor: '420000' }] },
    ],
  ]);
});

test('accounts without a bank save one by one through their own entry', async ({ page }) => {
  const { api } = await openBanks(page, { accounts: [...fixtureManualAccounts, piggyBank] });

  await row(page, 'Accounts without a bank').getByRole('button', { name: 'Update balances' }).click();
  const dialog = page.getByRole('dialog', { name: 'Update balances' });
  await dialog.getByLabel(cashTin.displayName, { exact: true }).fill('80');
  await dialog.getByLabel(piggyBank.displayName, { exact: true }).fill('12,000');
  await dialog.getByRole('button', { name: 'Save balances' }).click();
  await expect(dialog).toBeHidden();
  expect(writesOf(api.writes)).toEqual([
    ['PUT', `/api/manual-accounts/${cashTin.id}/entries/${today}`, { amountMinor: '8000' }],
    ['PUT', `/api/manual-accounts/${piggyBank.id}/entries/${today}`, { amountMinor: '12000' }],
  ]);
});

test.describe('accounts without a bank that fail', () => {
  const refused: MockReply = { status: 400, json: { error: 'dayInvalid' } };

  test('the only account failing says it was not saved and claims no other balance was', async ({ page }) => {
    await openBanks(page, { overrides: { 'PUT /api/manual-accounts/:id/entries/:day': () => refused } });
    await row(page, 'Accounts without a bank').getByRole('button', { name: 'Update balances' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update balances' });
    await dialog.getByLabel(cashTin.displayName, { exact: true }).fill('80');
    await dialog.getByRole('button', { name: 'Save balances' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(`Not saved: ${cashTin.displayName}. ${messageFor('dayInvalid')}`);
  });

  test('one of two failing names the account that was saved and the one that was not', async ({ page }) => {
    let entryPut: MockHandler | undefined;
    const { manual } = await openBanks(page, {
      accounts: [...fixtureManualAccounts, piggyBank],
      overrides: {
        'PUT /api/manual-accounts/:id/entries/:day': async (request) =>
          request.params.id === piggyBank.id ? refused : ((await entryPut?.(request)) ?? { status: 500 }),
      },
    });
    entryPut = manual.handlers['PUT /api/manual-accounts/:id/entries/:day'];
    await row(page, 'Accounts without a bank').getByRole('button', { name: 'Update balances' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update balances' });
    await dialog.getByLabel(cashTin.displayName, { exact: true }).fill('80');
    await dialog.getByLabel(piggyBank.displayName, { exact: true }).fill('12,000');
    await dialog.getByRole('button', { name: 'Save balances' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      `Saved: ${cashTin.displayName}. Not saved: ${piggyBank.displayName}. ${messageFor('dayInvalid')}`,
    );
  });

  test('a session that ends mid-save stops the remaining saves and opens the sign-in page', async ({ page }) => {
    let signedIn = true;
    const signedOut: MockReply = { status: 401, json: { error: 'signInRequired' } };
    let manualRead: MockHandler | undefined;
    const { api, manual } = await openBanks(page, {
      accounts: [...fixtureManualAccounts, piggyBank],
      overrides: {
        'GET /api/auth/me': () => (signedIn ? { status: 200, json: fixtureMe } : signedOut),
        'GET /api/bank-logins': () => (signedIn ? { status: 200, json: { logins: [fixtureLogin('synced')] } } : signedOut),
        'GET /api/manual-accounts': async (request) => (signedIn ? ((await manualRead?.(request)) ?? { status: 500 }) : signedOut),
        // The session ends with the first entry; every later call fails until the user signs in again.
        'PUT /api/manual-accounts/:id/entries/:day': () => {
          signedIn = false;
          return signedOut;
        },
      },
    });
    manualRead = manual.handlers['GET /api/manual-accounts'];
    await row(page, 'Accounts without a bank').getByRole('button', { name: 'Update balances' }).click();
    const dialog = page.getByRole('dialog', { name: 'Update balances' });
    await dialog.getByLabel(cashTin.displayName, { exact: true }).fill('80');
    await dialog.getByLabel(piggyBank.displayName, { exact: true }).fill('12,000');
    await dialog.getByRole('button', { name: 'Save balances' }).click();
    await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === '/sign-in?redirect=%2Fsettings%2Fbanks');
    expect(writesOf(api.writes)).toEqual([['PUT', `/api/manual-accounts/${cashTin.id}/entries/${today}`, { amountMinor: '8000' }]]);
  });
});

test.describe('amounts typed in the user locale', () => {
  const cases: readonly { readonly locale: MeResponse['preferences']['locale']; readonly typed: string; readonly minor: string }[] = [
    { locale: 'de-DE', typed: '1.234,56', minor: '123456' },
    { locale: 'en-GB', typed: '1,234.56', minor: '123456' },
    { locale: 'de-DE', typed: '\u221212,5', minor: '-1250' },
    { locale: 'en-GB', typed: '-0.07', minor: '-7' },
  ];
  for (const { locale, typed, minor } of cases) {
    test(`${typed} under ${locale} sends ${minor}`, async ({ page }) => {
      const { api } = await openBanks(page, { locale });
      await row(page, fixtureManualBank.name).getByRole('button', { name: 'Update balances' }).click();
      const dialog = page.getByRole('dialog', { name: 'Update balances' });
      await dialog.getByLabel(savingsBox.displayName, { exact: true }).fill(typed);
      await dialog.getByRole('button', { name: 'Save balances' }).click();
      await expect(dialog).toBeHidden();
      expect(api.writes.map(({ body }) => body)).toEqual([{ day: today, entries: [{ accountId: savingsBox.id, amountMinor: minor }] }]);
    });
  }

  const refusals: readonly { readonly locale: MeResponse['preferences']['locale']; readonly typed: string; readonly message: string }[] = [
    { locale: 'de-DE', typed: '12,345', message: 'Use at most 2 decimal places, such as 1.234,56.' },
    { locale: 'en-GB', typed: '12.345', message: 'Use at most 2 decimal places, such as 1,234.56.' },
    { locale: 'de-DE', typed: '1,234.56', message: 'Enter an amount such as 1.234,56.' },
    { locale: 'en-GB', typed: '12,34', message: 'Enter an amount such as 1,234.56.' },
    {
      locale: 'en-GB',
      typed: '10,000,000,000,000.01',
      message: `Enter an amount of at most ${formatAmount('1000000000000000', 'EUR', 'en-GB')}.`,
    },
  ];
  for (const { locale, typed, message } of refusals) {
    test(`${typed} under ${locale} is refused, never rounded`, async ({ page }) => {
      const { api } = await openBanks(page, { locale });
      await row(page, fixtureManualBank.name).getByRole('button', { name: 'Update balances' }).click();
      const dialog = page.getByRole('dialog', { name: 'Update balances' });
      const field = dialog.getByLabel(savingsBox.displayName, { exact: true });
      await field.fill(typed);
      await dialog.getByRole('button', { name: 'Save balances' }).click();
      await expect(dialog.getByText(message, { exact: true })).toBeVisible();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await expect(field).toHaveValue(typed);
      expect(api.writes).toHaveLength(0);
    });
  }
});

test('rename the bank, edit an account, then delete the account and the bank after confirming', async ({ page }) => {
  const { api } = await openBanks(page);
  const bank = row(page, fixtureManualBank.name);

  await menuItem(page, bank, fixtureManualBank.name, 'Rename bank');
  const rename = page.getByRole('dialog', { name: 'Rename bank' });
  await rename.getByLabel('Name').fill('Testbank Invest');
  await rename.getByRole('button', { name: 'Save' }).click();
  await expect(rename).toBeHidden();
  const renamed = row(page, 'Testbank Invest');

  await renamed.getByRole('button', { name: 'Accounts of Testbank Invest' }).click();
  const account = renamed.getByRole('listitem', { name: savingsBox.displayName });
  await menuItem(page, account, savingsBox.displayName, 'Edit account');
  const edit = page.getByRole('dialog', { name: 'Edit account' });
  await edit.getByLabel('Account name').fill('Alpha Rainy Day');
  await chooseOption(page, edit.getByRole('combobox', { name: 'Kind' }), 'Cash');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  const changed = renamed.getByRole('listitem', { name: 'Alpha Rainy Day' });
  await expect(changed).toContainText('Cash · EUR');

  await menuItem(page, changed, 'Alpha Rainy Day', 'Delete account');
  const deleteAccount = page.getByRole('alertdialog', { name: 'Delete Alpha Rainy Day?' });
  await expect(deleteAccount).toContainText('every balance entered for it');
  await deleteAccount.getByRole('button', { name: 'Cancel' }).click();
  await expect(deleteAccount).toBeHidden();
  await menuItem(page, changed, 'Alpha Rainy Day', 'Delete account');
  await deleteAccount.getByRole('button', { name: 'Delete account' }).click();
  await expect(changed).toHaveCount(0);

  await menuItem(page, renamed, 'Testbank Invest', 'Delete bank');
  const deleteBank = page.getByRole('alertdialog', { name: 'Delete Testbank Invest?' });
  await expect(deleteBank).toContainText(broker.displayName);
  await expect(deleteBank).toContainText('every balance entered for');
  await deleteBank.getByRole('button', { name: 'Delete bank' }).click();
  await expect(renamed).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeFocused();

  expect(writesOf(api.writes)).toEqual([
    ['PATCH', `/api/manual-banks/${fixtureManualBank.id}`, { name: 'Testbank Invest' }],
    ['PATCH', `/api/manual-accounts/${savingsBox.id}`, { displayName: 'Alpha Rainy Day', kind: 'cash' }],
    ['DELETE', `/api/manual-accounts/${savingsBox.id}`, undefined],
    ['DELETE', `/api/manual-banks/${fixtureManualBank.id}`, undefined],
  ]);
});
