import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { bankApi } from './support/bank-api';
import { type BankLogin, fixtureListing, fixtureLogin, fixtureLoginLabel, fixturePreferences } from './support/fixtures';
import { type MockApi, type MockRequest, mockApi } from './support/mock-api';

// Import history: a bank's CSV export sent as base64 of its exact bytes to
// `POST /api/accounts/:id/import`, from Choose accounts for an account not
// synced yet, and from the login's menu for any account it tracks. The file
// lives only as long as the open dialog.

const loginId = fixtureLogin('synced').id;
const everyday = { ...fixtureLogin('synced').accounts[0], through: null, lastResult: null } as BankLogin['accounts'][number];
const savings: BankLogin['accounts'][number] = {
  id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
  displayName: 'Alpha Savings',
  iban: 'DE02120300000000202051',
  kind: 'savings',
  through: '2026-12-13',
  lastResult: 'complete',
  lastReason: null,
};

/** Made-up bytes: Windows-1252 text with umlauts, then every byte value, past one 32 KiB chunk. */
function exportBytes(): Buffer {
  const head = Buffer.from('Umsatzanzeige;Datei erstellt am: 01.12.2026\nBuchung;Auftraggeber/Empf\u00e4nger;Betrag\n', 'latin1');
  const tail = Buffer.alloc(70_000);
  for (let index = 0; index < tail.length; index += 1) tail[index] = index % 256;
  return Buffer.concat([head, tail]);
}

const csvFile = (buffer: Buffer) => ({ name: 'Umsatzanzeige_DE89370400440532013000.csv', mimeType: 'text/csv', buffer });

const importWrites = (writes: readonly MockRequest[]) =>
  writes.filter(({ path }) => path.endsWith('/import')).map(({ method, path, body }) => [method, path, body]);

const fullDay = (day: string) =>
  new Intl.DateTimeFormat(fixturePreferences.locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );

async function mockBank(page: Page, login: BankLogin, overrides: Partial<MockApi> = {}) {
  const bank = bankApi([login], { [login.id]: fixtureListing });
  const api = await mockApi(page, { ...bank.handlers, ...overrides });
  return { bank, api };
}

async function openBanks(page: Page) {
  await page.goto('/settings/banks');
  await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeVisible();
}

async function openMenuItem(page: Page, item: string) {
  await page.getByRole('button', { name: `More actions for ${fixtureLoginLabel}` }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

const importDialog = (page: Page) => page.getByRole('dialog', { name: 'Import history' });
const chooseDialog = (page: Page) => page.getByRole('dialog', { name: 'Choose accounts' });

test('Choose accounts offers Import history for a tracked account not synced yet and sends the exact file', async ({ page }) => {
  const login: BankLogin = { ...fixtureLogin('synced'), accounts: [everyday] };
  const { bank, api } = await mockBank(page, login, {
    'POST /api/accounts/:id/import': () => {
      bank.update(loginId, { accounts: [{ ...everyday, through: '2026-11-30' }] });
      return { status: 200, json: { added: 42, skipped: 3, from: '2026-01-02', to: '2026-11-30' } };
    },
  });
  await openBanks(page);
  await openMenuItem(page, 'Choose accounts');
  await bank.finishRun(loginId);

  const tracked = chooseDialog(page).getByRole('listitem', { name: everyday.displayName, exact: true });
  await expect(tracked.getByRole('checkbox')).toBeChecked({ timeout: 10_000 });
  // Only the tracked account that has not been read yet offers it.
  await expect(chooseDialog(page).getByRole('button', { name: 'Import history' })).toHaveCount(1);
  await tracked.getByRole('button', { name: 'Import history' }).click();

  const dialog = importDialog(page);
  await expect(dialog).toBeVisible();
  // One account: nothing to choose.
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await expect(dialog.getByText("The account's CSV export from ING online banking.", { exact: true })).toBeVisible();
  const bytes = exportBytes();
  await dialog.getByLabel('CSV export').setInputFiles(csvFile(bytes));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(
    dialog.getByText(`Added 42 bookings from ${fullDay('2026-01-02')} to ${fullDay('2026-11-30')}.`, { exact: true }),
  ).toBeVisible();
  expect(importWrites(api.writes)).toEqual([['POST', `/api/accounts/${everyday.id}/import`, { file: bytes.toString('base64') }]]);

  // The logins were read again: once synced through a day, the account no longer offers it.
  await dialog.getByRole('button', { name: 'Close' }).first().click();
  await expect(dialog).toBeHidden();
  await expect(tracked.getByRole('checkbox')).toBeChecked();
  await expect(chooseDialog(page).getByRole('button', { name: 'Import history' })).toHaveCount(0);
});

test('the login menu offers the login accounts and imports into the chosen one; nothing new says so', async ({ page }) => {
  const login: BankLogin = { ...fixtureLogin('synced'), accounts: [{ ...everyday, through: '2026-12-13' }, savings] };
  const { api } = await mockBank(page, login, {
    'POST /api/accounts/:id/import': () => ({ status: 200, json: { added: 0, skipped: 12, from: null, to: null } }),
  });
  await openBanks(page);
  await openMenuItem(page, 'Import history');

  const dialog = importDialog(page);
  await dialog.getByRole('combobox', { name: 'Account' }).click();
  await expect(page.getByRole('option')).toHaveText([everyday.displayName, savings.displayName]);
  await page.getByRole('option', { name: savings.displayName }).click();
  await expect(dialog.getByRole('combobox', { name: 'Account' })).toHaveText(savings.displayName);

  const bytes = Buffer.from('Buchung;Betrag\n01.11.2026;-12,50\n', 'latin1');
  await dialog.getByLabel('CSV export').setInputFiles(csvFile(bytes));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();

  await expect(dialog.getByText('Nothing new. These bookings are already stored.', { exact: true })).toBeVisible();
  expect(importWrites(api.writes)).toEqual([['POST', `/api/accounts/${savings.id}/import`, { file: bytes.toString('base64') }]]);
});

test('a refused import shows its message, a running sync the busy message, and an oversized file is not sent', async ({ page }) => {
  let answer = { status: 409, json: { error: 'importGap' } };
  const { api } = await mockBank(page, fixtureLogin('synced'), { 'POST /api/accounts/:id/import': () => answer });
  await openBanks(page);
  await openMenuItem(page, 'Import history');

  const dialog = importDialog(page);
  const field = dialog.getByLabel('CSV export');
  const importButton = dialog.getByRole('button', { name: 'Import', exact: true });
  await field.setInputFiles(csvFile(Buffer.from('Buchung;Betrag\n', 'latin1')));
  await importButton.click();
  await expect(dialog.getByText(messageFor('importGap'), { exact: true })).toBeVisible();

  answer = { status: 409, json: { error: 'syncRunning' } };
  await importButton.click();
  await expect(dialog.getByText(messageFor('runInProgress'), { exact: true })).toBeVisible();
  await expect(dialog.getByText(messageFor('syncRunning'), { exact: true })).toHaveCount(0);
  expect(importWrites(api.writes)).toHaveLength(2);

  await field.setInputFiles(csvFile(Buffer.alloc(2_097_153, 0x41)));
  await importButton.click();
  await expect(dialog.getByText(messageFor('importTooLarge'), { exact: true })).toBeVisible();
  expect(importWrites(api.writes)).toHaveLength(2);
});

test('the chosen file and the result go when the dialog closes', async ({ page }) => {
  await mockBank(page, fixtureLogin('synced'), {
    'POST /api/accounts/:id/import': () => ({ status: 200, json: { added: 1, skipped: 0, from: '2026-11-02', to: '2026-11-02' } }),
  });
  await openBanks(page);
  await openMenuItem(page, 'Import history');

  const dialog = importDialog(page);
  await dialog.getByLabel('CSV export').setInputFiles(csvFile(Buffer.from('Buchung;Betrag\n', 'latin1')));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(
    dialog.getByText(`Added 1 booking from ${fullDay('2026-11-02')} to ${fullDay('2026-11-02')}.`, { exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: `More actions for ${fixtureLoginLabel}` })).toBeFocused();

  await openMenuItem(page, 'Import history');
  await expect(dialog.getByLabel('CSV export')).toBeVisible();
  await expect(dialog.getByLabel('CSV export')).toHaveValue('');
  await expect(dialog.getByText(/^Added /)).toHaveCount(0);
});

test('the import dialog fits a 390 px phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  const login: BankLogin = { ...fixtureLogin('synced'), accounts: [{ ...everyday, through: '2026-12-13' }, savings] };
  await mockBank(page, login, {
    'POST /api/accounts/:id/import': () => ({ status: 409, json: { error: 'importBalanceMismatch' } }),
  });
  await openBanks(page);
  await openMenuItem(page, 'Import history');

  const dialog = importDialog(page);
  await dialog.getByLabel('CSV export').setInputFiles(csvFile(Buffer.from('Buchung;Betrag\n', 'latin1')));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByText(messageFor('importBalanceMismatch'), { exact: true })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Account' })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const inner = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(inner).toBeLessThanOrEqual(0);
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= 390).toBe(true);
});
