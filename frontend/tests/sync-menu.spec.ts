import { expect, test } from '@playwright/test';
import { type BankLogin, fixtureLogin } from './support/fixtures';
import { mockApi } from './support/mock-api';

// The header sync menu maps every bank login to one sync state. Each case
// below also carries the condition of the next lower row, so a label proves
// the precedence between neighbours as well as the mapping itself.

const now = new Date('2026-12-14T05:12:40.000Z');

const synced = fixtureLogin('synced');
const lastRun = synced.lastRun ?? undefined;
if (lastRun === undefined) throw new Error('The synced fixture has a last run.');

const overdue: BankLogin['webSignIn'] = { confirmedAt: '2026-08-01T10:00:00.000Z', dueAt: '2026-10-30T10:00:00.000Z', status: 'overdue' };

const cases: readonly { readonly name: string; readonly login: Partial<BankLogin>; readonly label: string }[] = [
  { name: 'run in progress', login: { run: { kind: 'sync', startedAt: '2026-12-14T05:12:00.000Z' }, authHalted: true }, label: 'Syncing' },
  { name: 'authentication halted', login: { authHalted: true, approvalNeededSince: '2026-12-14T05:00:20.000Z' }, label: 'Sync failed' },
  {
    name: 'approval pending',
    login: { approvalNeededSince: '2026-12-14T05:00:20.000Z', webSignIn: overdue, credentials: 'missing' },
    label: 'Approval needed',
  },
  { name: 'web sign-in overdue', login: { webSignIn: overdue, credentials: 'missing' }, label: 'Approval needed' },
  { name: 'credentials missing', login: { credentials: 'missing', interrupted: true }, label: 'Sync failed' },
  { name: 'run interrupted', login: { interrupted: true, lastRun: null }, label: 'Sync failed' },
  { name: 'never run', login: { lastRun: null }, label: 'Never synced' },
  { name: 'last run complete', login: {}, label: 'Synced 12 minutes ago' },
  { name: 'last run needs action', login: { lastRun: { ...lastRun, result: 'actionRequired' } }, label: 'Approval needed' },
  { name: 'last run failed', login: { lastRun: { ...lastRun, result: 'failed', reason: 'replyMalformed' } }, label: 'Sync failed' },
  { name: 'last run without a known result', login: { lastRun: { ...lastRun, result: null } }, label: 'Sync failed' },
];

const logins: BankLogin[] = cases.map((entry, index) => ({
  ...synced,
  id: `5d2e8f14-7a3b-4c6d-8e9f-0a1b2c3d4e${index.toString(16).padStart(2, '0')}`,
  label: `Bank login ${entry.name}`,
  ...entry.login,
}));

test('each login shows the label of its sync state', async ({ page }) => {
  await page.clock.setFixedTime(now);
  await mockApi(page, { 'GET /api/bank-logins': () => ({ status: 200, json: { logins } }) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  await page.getByRole('button', { name: /^Sync: / }).click();
  const menu = page.getByRole('menu');
  for (const entry of cases) {
    const item = menu.getByRole('menuitem', { name: new RegExp(`^Bank login ${entry.name} `) });
    await expect(item, entry.name).toContainText(entry.label);
    await expect(item, entry.name).toHaveAttribute('href', '/settings/banks');
  }
});

test('no logins shows "No bank connected" linking to the banks tab', async ({ page }) => {
  await mockApi(page, { 'GET /api/bank-logins': () => ({ status: 200, json: { logins: [] } }) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');

  await page.getByRole('button', { name: /^Sync: / }).click();
  const item = page.getByRole('menuitem', { name: 'No bank connected' });
  await expect(item).toHaveAttribute('href', '/settings/banks');
  await item.click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/banks');
});
