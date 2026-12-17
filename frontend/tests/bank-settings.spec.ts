import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { type BankApi, bankApi, newLoginId } from './support/bank-api';
import { type BankLogin, type FixtureLoginState, fixtureLogin, fixtureLoginLabel } from './support/fixtures';
import { type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The Banks and sync tab's bank logins: each login's state, primary action and
// automatic-sync line, the 2 s poll while a run is going, and the dialogs that
// add, sign in, change, rename and remove a login. The PIN never outlives the
// form that sends it.

const loginId = fixtureLogin('synced').id;
const bankUsername = 'alpha-household-7';
const bankPin = 'Qx7-lantern-Zebra';
const syncOn = { enabled: true, time: '06:00' } as const;

function loginIn(state: FixtureLoginState, change: Partial<BankLogin> = {}): BankLogin {
  return { ...fixtureLogin(state), ...change };
}

async function openBanks(page: Page) {
  await page.goto('/settings/banks');
  await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeVisible();
}

const loginRow = (page: Page, label = fixtureLoginLabel) => page.getByRole('listitem', { name: label, exact: true });
const moreActions = (row: Locator, label = fixtureLoginLabel) => row.getByRole('button', { name: `More actions for ${label}` });

async function openMenuItem(page: Page, item: string, label = fixtureLoginLabel) {
  await moreActions(loginRow(page, label), label).click();
  await page.getByRole('menuitem', { name: item }).click();
}

const writesOf = (writes: readonly MockRequest[]) => writes.map(({ method, path, body }) => [method, path, body]);

async function mockBank(page: Page, logins: readonly BankLogin[], overrides: Partial<MockApi> = {}) {
  const bank = bankApi(logins);
  const api = await mockApi(page, { ...bank.handlers, ...overrides });
  return { bank, api };
}

test.describe('login rows', () => {
  const now = new Date('2026-12-14T05:12:40.000Z');
  const cases: readonly {
    readonly state: FixtureLoginState;
    readonly sync: BankLogin['sync'];
    readonly badge: string;
    readonly line: string;
    readonly action: string | null;
  }[] = [
    { state: 'synced', sync: syncOn, badge: 'Synced 12 minutes ago', line: 'Automatic sync at 06:00', action: 'Sync now' },
    { state: 'syncing', sync: syncOn, badge: 'Syncing', line: 'Automatic sync at 06:00', action: null },
    {
      state: 'approvalNeeded',
      sync: syncOn,
      badge: 'Approval needed',
      line: 'Automatic sync paused until you sign in',
      action: 'Sign in to ING',
    },
    { state: 'signInDue', sync: syncOn, badge: 'Synced 12 minutes ago', line: 'Automatic sync at 06:00', action: 'Sign in to ING' },
    { state: 'halted', sync: syncOn, badge: 'Sync failed', line: 'Automatic sync paused until you sign in', action: 'Sign in to ING' },
    {
      state: 'credentialsMissing',
      sync: { enabled: false, time: '06:00' },
      badge: 'Sync failed',
      line: 'Automatic sync off',
      action: 'Add login',
    },
    { state: 'interrupted', sync: syncOn, badge: 'Sync failed', line: 'Automatic sync paused until you sign in', action: 'Recover' },
    {
      state: 'noItems',
      sync: { enabled: false, time: '21:15' },
      badge: 'Never synced',
      line: 'Automatic sync off',
      action: 'Choose accounts',
    },
    {
      state: 'neverSynced',
      sync: { enabled: true, time: '21:15' },
      badge: 'Never synced',
      line: 'Automatic sync at 21:15',
      action: 'Sync now',
    },
    { state: 'failed', sync: syncOn, badge: 'Sync failed', line: 'Automatic sync at 06:00', action: 'Sync now' },
  ];

  test('each login shows its sync badge, automatic-sync line and primary action', async ({ page }) => {
    await page.clock.setFixedTime(now);
    const logins = cases.map(({ state, sync }, index) =>
      loginIn(state, { id: `5d2e8f14-7a3b-4c6d-8e9f-0a1b2c3d4e${index.toString(16).padStart(2, '0')}`, label: `Bank ${state}`, sync }),
    );
    await mockBank(page, logins);
    await openBanks(page);

    for (const { state, badge, line, action } of cases) {
      const label = `Bank ${state}`;
      const row = loginRow(page, label);
      await expect(row.getByText(badge, { exact: true }), state).toBeVisible();
      await expect(row.getByText(line, { exact: true }), state).toBeVisible();
      await expect(row.getByRole('button'), state).toHaveCount(action === null ? 1 : 2);
      if (action !== null) await expect(row.getByRole('button', { name: action, exact: true }), state).toBeVisible();
      await expect(moreActions(row, label), state).toBeVisible();
    }
  });

  test('no bank login shows the first-run state with Add bank', async ({ page }) => {
    // No manual bank either: the default mock lists one.
    await mockBank(page, [], { 'GET /api/manual-accounts': () => ({ status: 200, json: { banks: [], accounts: [] } }) });
    await openBanks(page);
    await expect(page.getByRole('heading', { name: 'No bank connected yet' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add bank' }).first()).toBeVisible();
  });
});

test.describe('row layout', () => {
  test('the summary names no bank beside the ING badge, and badge and actions share one centre line', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockBank(page, [loginIn('signInDue')]);
    await openBanks(page);

    const row = loginRow(page);
    await expect(row.getByText(/^1 account$/)).toBeVisible();
    await expect(row.getByText('ING', { exact: true })).toHaveCount(1);
    const badge = await row.getByText('ING', { exact: true }).boundingBox();
    const action = await row.getByRole('button', { name: 'Sign in to ING' }).boundingBox();
    const centre = (box: typeof badge) => (box?.y ?? 0) + (box?.height ?? 0) / 2;
    expect(Math.abs(centre(badge) - centre(action))).toBeLessThanOrEqual(2);
  });
});

test.describe('web sign-in', () => {
  const dueAt = '2026-12-16T10:00:00.000Z';
  const day = (instant: string) =>
    new Intl.DateTimeFormat('en-DE', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(instant));

  test('a sign-in due soon names the day by which to sign in', async ({ page }) => {
    await mockBank(page, [loginIn('signInDue')]);
    await openBanks(page);
    await expect(loginRow(page).getByText(`Sign in to ING by ${day(dueAt)}`, { exact: true })).toBeVisible();
  });

  test('an overdue sign-in names the day it was due', async ({ page }) => {
    const overdueAt = '2026-11-30T10:00:00.000Z';
    await mockBank(page, [
      loginIn('synced', { webSignIn: { confirmedAt: '2026-09-01T10:00:00.000Z', dueAt: overdueAt, status: 'overdue' } }),
    ]);
    await openBanks(page);
    await expect(loginRow(page).getByText(`ING sign-in overdue since ${day(overdueAt)}`, { exact: true })).toBeVisible();
  });

  test('a sign-in that is not due shows no sign-in line', async ({ page }) => {
    await mockBank(page, [loginIn('synced')]);
    await openBanks(page);
    await expect(loginRow(page).getByText(/^Sign in to ING by |^ING sign-in overdue/)).toHaveCount(0);
  });
});

test.describe('runs and polling', () => {
  test('Sync now starts a run, the list polls every 2 s while it runs, then shows the result and stops', async ({ page }) => {
    // Page time moves only when the test moves it, so the 2 s are counted on the page's own clock.
    const start = new Date('2026-12-14T08:30:00.000Z');
    await page.clock.install({ time: start });
    let started = false;
    let readsAfterStart = 0;
    let bank: BankApi | undefined;
    const sync = (request: MockRequest) => {
      started = true;
      return bank?.handlers['POST /api/bank-logins/:id/sync']?.(request) ?? { status: 500 };
    };
    const read = (request: MockRequest) => {
      if (started) {
        readsAfterStart += 1;
        // The run ends before the third read after the start.
        if (readsAfterStart === 3) {
          bank?.update(loginId, {
            run: null,
            lastRun: { kind: 'sync', startedAt: start.toISOString(), finishedAt: start.toISOString(), result: 'complete', reason: null },
          });
        }
      }
      return bank?.handlers['GET /api/bank-logins']?.(request) ?? { status: 500 };
    };
    const mocked = await mockBank(page, [loginIn('neverSynced')], { 'POST /api/bank-logins/:id/sync': sync, 'GET /api/bank-logins': read });
    bank = mocked.bank;
    await openBanks(page);
    await page.clock.pauseAt(new Date(start.getTime() + 60_000));

    const row = loginRow(page);
    await row.getByRole('button', { name: 'Sync now' }).click();
    await expect.poll(() => mocked.api.writes.length).toBe(1);
    // TanStack Query hands answers to React in 0 ms timers: run the due ones until the row shows the run.
    await expect
      .poll(async () => {
        await page.clock.runFor(0);
        return await row.getByText('Syncing', { exact: true }).count();
      })
      .toBe(1);
    expect(writesOf(mocked.api.writes)).toEqual([['POST', `/api/bank-logins/${loginId}/sync`, undefined]]);

    // Each answer restarts the 2 s: one read after 2000 ms, none before.
    for (let reads = 1; reads <= 3; reads += 1) {
      await page.clock.runFor(1_999);
      await page.waitForTimeout(150);
      expect(readsAfterStart, `read ${reads} came early`).toBe(reads - 1);
      const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bank-logins');
      await page.clock.runFor(1);
      await answered;
      expect(readsAfterStart).toBe(reads);
      // Let the page take the answer before its clock moves on.
      await page.waitForTimeout(150);
    }
    await expect
      .poll(async () => {
        await page.clock.runFor(0);
        return await row.getByText(/^Synced /).count();
      })
      .toBe(1);

    // With no run left, the list is not read again.
    await page.clock.runFor(2_000);
    await page.clock.runFor(2_000);
    await page.waitForTimeout(300);
    expect(readsAfterStart).toBe(3);
  });

  test('Sync now while a listing runs shows runInProgress and the poll keeps running', async ({ page }) => {
    const listing = loginIn('synced', { run: { kind: 'listing', startedAt: '2026-12-14T08:30:00.000Z' } });
    const { bank } = await mockBank(page, [listing], {
      'POST /api/bank-logins/:id/sync': () => ({ status: 409, json: { error: 'runInProgress' } }),
    });
    await openBanks(page);

    await openMenuItem(page, 'Sync now');
    const row = loginRow(page);
    await expect(row.getByText(messageFor('runInProgress'))).toBeVisible();
    const readsBefore = bank.reads();
    await expect.poll(() => bank.reads(), { timeout: 6_000 }).toBeGreaterThanOrEqual(readsBefore + 2);
    await expect(row.getByText('Syncing', { exact: true })).toBeVisible();
    await expect(row.getByText(messageFor('runInProgress'))).toBeVisible();
  });

  test('two quick saves during a run each update the row; a late poll answer does not undo them', async ({ page }) => {
    const running = loginIn('synced', { run: { kind: 'listing', startedAt: '2026-12-14T08:30:00.000Z' } });
    let bank: BankApi | undefined;
    let holdReads = false;
    let heldRelease: (() => void) | undefined;
    let releasedOnce = false;
    const read = async (request: MockRequest): Promise<MockReply> => {
      const answer = bank?.handlers['GET /api/bank-logins']?.(request) ?? { status: 500 };
      if (!holdReads) return answer;
      // Every later read hangs, so only the held answer can change the row after the saves.
      if (releasedOnce || heldRelease !== undefined) return new Promise<MockReply>(() => {});
      await new Promise<void>((resolve) => {
        heldRelease = resolve;
      });
      releasedOnce = true;
      return answer;
    };
    const mocked = await mockBank(page, [running], { 'GET /api/bank-logins': read });
    bank = mocked.bank;
    await openBanks(page);

    holdReads = true;
    await expect.poll(() => heldRelease !== undefined, { timeout: 5_000 }).toBe(true);

    await openMenuItem(page, 'Automatic sync…');
    const syncDialog = page.getByRole('dialog', { name: 'Automatic sync' });
    await syncDialog.getByRole('switch', { name: 'Sync automatically every day' }).click();
    await syncDialog.getByLabel('Sync time').fill('07:30');
    await syncDialog.getByRole('button', { name: 'Save' }).click();
    await expect(syncDialog).toBeHidden();
    await expect(loginRow(page).getByText('Automatic sync at 07:30', { exact: true })).toBeVisible();

    await openMenuItem(page, 'Rename');
    const renameDialog = page.getByRole('dialog', { name: 'Rename bank' });
    await renameDialog.getByLabel('Name').fill('Alpha Joint Banking');
    await renameDialog.getByRole('button', { name: 'Save' }).click();
    await expect(renameDialog).toBeHidden();
    const renamed = loginRow(page, 'Alpha Joint Banking');
    await expect(renamed.getByText('Automatic sync at 07:30', { exact: true })).toBeVisible();

    expect(writesOf(mocked.api.writes)).toEqual([
      ['PATCH', `/api/bank-logins/${loginId}`, { sync: { enabled: true, time: '07:30' } }],
      ['PATCH', `/api/bank-logins/${loginId}`, { label: 'Alpha Joint Banking' }],
    ]);

    const lateAnswer = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/bank-logins');
    heldRelease?.();
    await lateAnswer;
    await page.waitForTimeout(500);
    expect(await renamed.count()).toBe(1);
    expect(await renamed.getByText('Automatic sync at 07:30', { exact: true }).count()).toBe(1);
  });

  test('Recover closes the interrupted run and then opens the sign-in dialog', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('interrupted', { sync: syncOn })]);
    await openBanks(page);

    await loginRow(page).getByRole('button', { name: 'Recover' }).click();
    await expect(page.getByRole('dialog', { name: 'Sign in to ING' })).toBeVisible();
    expect(writesOf(api.writes)).toEqual([['POST', `/api/bank-logins/${loginId}/recover`, undefined]]);
  });
});

test.describe('add a bank', () => {
  test('Add bank sends the login with its automatic sync, starts the listing and keeps no PIN anywhere', async ({ page }) => {
    const seen: string[] = [];
    page.on('console', (message) => seen.push(message.text()));
    const requests: { readonly key: string; readonly url: string; readonly body: string }[] = [];
    page.on('request', (request) =>
      requests.push({ key: `${request.method()} ${new URL(request.url()).pathname}`, url: request.url(), body: request.postData() ?? '' }),
    );
    const { api } = await mockBank(page, [loginIn('synced')]);
    await openBanks(page);

    const addBank = page.getByRole('button', { name: 'Add bank' });
    const dialog = page.getByRole('dialog', { name: 'Add a bank' });
    const name = dialog.getByLabel('Name', { exact: true });
    const username = dialog.getByLabel('Login name', { exact: true });
    const pin = dialog.getByLabel('PIN', { exact: true });
    const automatic = dialog.getByRole('switch', { name: 'Sync automatically every day' });
    const time = dialog.getByLabel('Sync time');

    // Typed, then cancelled: nothing is sent and the next opening is empty.
    await addBank.click();
    await expect(pin).toHaveAttribute('type', 'password');
    await expect(pin).toHaveAttribute('autocomplete', 'off');
    await username.fill(bankUsername);
    await pin.fill(bankPin);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await addBank.click();
    await expect(name).toHaveValue('ING');
    await expect(username).toHaveValue('');
    await expect(pin).toHaveValue('');
    await expect(automatic).toHaveAttribute('aria-checked', 'false');
    await expect(time).toHaveValue('06:00');
    await expect(time).toHaveAttribute('step', '60');

    await name.fill('Alpha ING');
    await username.fill(bankUsername);
    await pin.fill(bankPin);
    await automatic.click();
    await time.fill('07:30');
    await dialog.getByRole('button', { name: 'Connect bank' }).click();
    await expect(dialog).toBeHidden();
    await expect
      .poll(() => writesOf(api.writes))
      .toEqual([
        [
          'POST',
          '/api/bank-logins',
          { bank: 'ing', label: 'Alpha ING', username: bankUsername, pin: bankPin, sync: { enabled: true, time: '07:30' } },
        ],
        ['POST', `/api/bank-logins/${newLoginId}/listing`, undefined],
      ]);
    // The listing opens Choose accounts; closing it leaves the new login's row.
    const choose = page.getByRole('dialog', { name: 'Choose accounts' });
    await expect(choose).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(choose).toBeHidden();
    await expect(loginRow(page, 'Alpha ING')).toBeVisible();

    // Reopened after a success: empty again.
    await addBank.click();
    await expect(username).toHaveValue('');
    await expect(pin).toHaveValue('');
    await expect(automatic).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // The PIN left with the one request that carries it: not in the page, its fields, storage, the console or any other request.
    expect(await page.content()).not.toContain(bankPin);
    const inputValues = await page.evaluate(() => [...document.querySelectorAll('input')].map((input) => input.value));
    expect(inputValues.join('\n')).not.toContain(bankPin);
    const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
    expect(storage).not.toContain(bankPin);
    expect(seen.join('\n')).not.toContain(bankPin);
    expect(requests.filter(({ key }) => key === 'POST /api/bank-logins')).toHaveLength(1);
    for (const { key, url, body } of requests.filter((request) => request.key !== 'POST /api/bank-logins')) {
      expect(`${url} ${body}`, key).not.toContain(bankPin);
    }
  });

  test('loginDuplicate shows its message and keeps the dialog with its values', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('synced')], {
      'POST /api/bank-logins': () => ({ status: 409, json: { error: 'loginDuplicate' } }),
    });
    await openBanks(page);

    await page.getByRole('button', { name: 'Add bank' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a bank' });
    await dialog.getByLabel('Login name', { exact: true }).fill(bankUsername);
    await dialog.getByLabel('PIN', { exact: true }).fill(bankPin);
    await dialog.getByRole('button', { name: 'Connect bank' }).click();

    await expect(dialog.getByText(messageFor('loginDuplicate'))).toBeVisible();
    await expect(dialog.getByLabel('Login name', { exact: true })).toHaveValue(bankUsername);
    expect(api.writes.map(({ method, path }) => `${method} ${path}`)).toEqual(['POST /api/bank-logins']);
  });
});

test.describe('automatic sync switched off', () => {
  test('a cleared time does not stop a save once automatic sync is off, in Automatic sync and in Add bank', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('synced', { sync: syncOn })]);
    await openBanks(page);

    await openMenuItem(page, 'Automatic sync…');
    const syncDialog = page.getByRole('dialog', { name: 'Automatic sync' });
    await syncDialog.getByLabel('Sync time').fill('');
    await syncDialog.getByRole('switch', { name: 'Sync automatically every day' }).click();
    await syncDialog.getByRole('button', { name: 'Save' }).click();
    await expect(syncDialog).toBeHidden();
    await expect(loginRow(page).getByText('Automatic sync off', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Add bank' }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add a bank' });
    await addDialog.getByLabel('Login name', { exact: true }).fill(bankUsername);
    await addDialog.getByLabel('PIN', { exact: true }).fill(bankPin);
    const automatic = addDialog.getByRole('switch', { name: 'Sync automatically every day' });
    await automatic.click();
    await addDialog.getByLabel('Sync time').fill('');
    await automatic.click();
    await addDialog.getByRole('button', { name: 'Connect bank' }).click();
    await expect(addDialog).toBeHidden();

    await expect
      .poll(() => writesOf(api.writes).slice(0, 2))
      .toEqual([
        ['PATCH', `/api/bank-logins/${loginId}`, { sync: { enabled: false, time: '06:00' } }],
        [
          'POST',
          '/api/bank-logins',
          { bank: 'ing', label: 'ING', username: bankUsername, pin: bankPin, sync: { enabled: false, time: '06:00' } },
        ],
      ]);
  });
});

test.describe('sign in and change login', () => {
  test('a halted login: the sign-in dialog warns about a wrong PIN, posts Done and then offers Sync now', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('halted', { sync: syncOn })]);
    await openBanks(page);

    await loginRow(page).getByRole('button', { name: 'Sign in to ING' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign in to ING' });
    await expect(dialog.getByText('Sign in at ing.de or in the ING app with this login.')).toBeVisible();
    await expect(dialog.getByText(/Done after a wrong PIN costs one more failed sign-in/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Change login' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Sync now' })).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.getByRole('button', { name: 'Sync now' }).click();
    await expect(dialog).toBeHidden();
    await expect(loginRow(page).getByText('Syncing', { exact: true })).toBeVisible();
    expect(writesOf(api.writes)).toEqual([
      ['POST', `/api/bank-logins/${loginId}/web-sign-in`, undefined],
      ['POST', `/api/bank-logins/${loginId}/sync`, undefined],
    ]);
  });

  test('approval needed: the sign-in dialog offers Sync now and no Done', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('approvalNeeded')]);
    await openBanks(page);

    await loginRow(page).getByRole('button', { name: 'Sign in to ING' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign in to ING' });
    await expect(dialog.getByRole('button', { name: 'Done' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Sync now' }).click();
    await expect(dialog).toBeHidden();
    expect(writesOf(api.writes)).toEqual([['POST', `/api/bank-logins/${loginId}/sync`, undefined]]);
  });

  test('Change login sends the new login name and PIN and keeps neither', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('synced')]);
    await openBanks(page);

    await openMenuItem(page, 'Change login');
    const dialog = page.getByRole('dialog', { name: 'Change login' });
    const pin = dialog.getByLabel('PIN', { exact: true });
    await expect(pin).toHaveAttribute('type', 'password');
    await expect(pin).toHaveAttribute('autocomplete', 'off');
    await dialog.getByLabel('Login name', { exact: true }).fill(bankUsername);
    await pin.fill(bankPin);
    await dialog.getByRole('button', { name: 'Save login' }).click();
    await expect(dialog).toBeHidden();
    expect(writesOf(api.writes)).toEqual([['PUT', `/api/bank-logins/${loginId}/credentials`, { username: bankUsername, pin: bankPin }]]);

    await openMenuItem(page, 'Change login');
    await expect(dialog.getByLabel('Login name', { exact: true })).toHaveValue('');
    await expect(pin).toHaveValue('');
  });

  test('while Save login runs, the busy button keeps the focus and Enter sends nothing more', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('synced')]);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // Counted as sent, before the answer: a second save would be sent while the first is held.
    let sent = 0;
    await page.route('**/api/bank-logins/*/credentials', async (route) => {
      sent += 1;
      await held;
      await route.fallback();
    });
    await openBanks(page);

    await openMenuItem(page, 'Change login');
    const dialog = page.getByRole('dialog', { name: 'Change login' });
    await dialog.getByLabel('Login name', { exact: true }).fill(bankUsername);
    const pin = dialog.getByLabel('PIN', { exact: true });
    await pin.fill(bankPin);
    await pin.press('Enter');
    const saving = dialog.getByRole('button', { name: 'Saving' });
    await expect(saving).toBeDisabled();
    await pin.press('Enter');
    await saving.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    await expect(saving).toBeFocused();
    release();
    await expect(dialog).toBeHidden();
    expect(sent).toBe(1);
    expect(writesOf(api.writes)).toEqual([['PUT', `/api/bank-logins/${loginId}/credentials`, { username: bankUsername, pin: bankPin }]]);
  });
});

test.describe('remove and focus', () => {
  test('Remove bank asks first, names what is deleted and then deletes the login', async ({ page }) => {
    const { api } = await mockBank(page, [loginIn('synced')]);
    await openBanks(page);

    await openMenuItem(page, 'Remove bank');
    const confirm = page.getByRole('alertdialog', { name: `Remove ${fixtureLoginLabel}?` });
    await expect(confirm).toContainText('login name and PIN');
    await expect(confirm).toContainText('depots');
    await expect(confirm).toContainText('only you own');
    await expect(confirm).toContainText('co-owners');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toBeHidden();
    expect(api.writes).toHaveLength(0);

    await openMenuItem(page, 'Remove bank');
    await confirm.getByRole('button', { name: 'Remove bank' }).click();
    await expect(confirm).toBeHidden();
    await expect(loginRow(page)).toHaveCount(0);
    expect(writesOf(api.writes)).toEqual([['DELETE', `/api/bank-logins/${loginId}`, undefined]]);
  });

  test('Escape closes a bank dialog and returns focus to the button that opened it', async ({ page }) => {
    await mockBank(page, [loginIn('halted')]);
    await openBanks(page);

    const signIn = loginRow(page).getByRole('button', { name: 'Sign in to ING' });
    await signIn.click();
    await expect(page.getByRole('dialog', { name: 'Sign in to ING' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(signIn).toBeFocused();

    await openMenuItem(page, 'Rename');
    await expect(page.getByRole('dialog', { name: 'Rename bank' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(moreActions(loginRow(page))).toBeFocused();
  });

  test('after Remove bank the Bank connections heading takes the focus', async ({ page }) => {
    await mockBank(page, [loginIn('synced'), loginIn('synced', { id: '5d2e8f14-7a3b-4c6d-8e9f-0a1b2c3d4e60', label: 'Bank kept' })]);
    await openBanks(page);

    await openMenuItem(page, 'Remove bank');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove bank' }).click();
    await expect(loginRow(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Bank connections', level: 2 })).toBeFocused();
  });

  test('closing the sign-in dialog that Recover opened gives the focus back to the row, now on Sign in to ING', async ({ page }) => {
    await mockBank(page, [loginIn('interrupted')]);
    // A slow answer lets the page paint while Recover runs, as on a busy machine.
    await page.route('**/api/bank-logins/*/recover', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fallback();
    });
    await openBanks(page);

    // The Recover button stays in place and becomes the row's next action.
    await loginRow(page).getByRole('button', { name: 'Recover' }).click();
    const dialog = page.getByRole('dialog', { name: 'Sign in to ING' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(loginRow(page).getByRole('button', { name: 'Sign in to ING' })).toBeFocused();
  });

  test('on a short phone screen a dialog scrolls, and its buttons stay reachable inside the screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 640 });
    await mockBank(page, [loginIn('synced')]);
    await openBanks(page);

    await page.getByRole('button', { name: 'Add bank' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a bank' });
    // Measured once the opening zoom has ended.
    await dialog.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
    const box = await dialog.boundingBox();
    expect(box?.y ?? -1, 'dialog top inside the screen with a margin').toBeGreaterThanOrEqual(8);
    expect((box?.y ?? 0) + (box?.height ?? 0), 'dialog bottom inside the screen with a margin').toBeLessThanOrEqual(632);
    const connect = dialog.getByRole('button', { name: 'Connect bank' });
    await connect.scrollIntoViewIfNeeded();
    const button = await connect.boundingBox();
    expect((button?.y ?? 0) + (button?.height ?? 0)).toBeLessThanOrEqual(640);
  });
});
