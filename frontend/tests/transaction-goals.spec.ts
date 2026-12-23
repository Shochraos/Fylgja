import { expect, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatDay } from '../src/lib/format';
import { fixtureEntries, fixturePreferences } from './support/fixtures';
import { fixtureGoal, savingsAccount } from './support/goal-api';
import { taggingApi } from './support/goal-tagging-api';
import { type MockApi, type MockHandler, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// Goals in the transactions table on a pinned 18 Nov 2026: the control of a
// row, which goals it offers, and the selection bar.

const today = '2026-11-18';
const november = fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today);
const internalError: MockReply = { status: 500, json: { error: 'internalError' } };

function booked(text: string) {
  const entry = november.find((item) => item.kind === 'booked' && item.description === text);
  if (entry === undefined || entry.kind !== 'booked') throw new Error(`No booked entry "${text}".`);
  return entry;
}

const rent = booked('Rent November');
const pizzeria = booked('Pizzeria Beispiel');
/** The one booking of the savings account on the first page. */
const saved = booked('Transfer to Alpha Everyday Account');

const holiday = fixtureGoal({ id: '2d000000-0000-4000-8000-000000000001', name: 'Holiday' });
const bicycle = fixtureGoal({ id: '2d000000-0000-4000-8000-000000000002', name: 'Bicycle', kind: 'account', account: savingsAccount });
const dollars = fixtureGoal({ id: '2d000000-0000-4000-8000-000000000003', name: 'Dollars', currency: 'USD' });
const buffer = fixtureGoal({
  id: '2d000000-0000-4000-8000-000000000004',
  name: 'Buffer',
  kind: 'balance',
  account: savingsAccount,
  tags: null,
  automatic: null,
});
const laptop = fixtureGoal({ id: '2d000000-0000-4000-8000-000000000005', name: 'Laptop', archived: true });
const everyGoal = [holiday, bicycle, dollars, buffer, laptop];

const card = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Transactions' });
const bodyRows = (page: Page) => card(page).getByRole('table').getByRole('rowgroup').nth(1).getByRole('row');
const rowOf = (page: Page, text: string) => bodyRows(page).filter({ has: page.getByText(text, { exact: true }) });
const named = (entry: { readonly description: string | null; readonly bookingDate: string }) =>
  `${entry.description}, ${formatDay(entry.bookingDate, fixturePreferences.locale, today)}`;
/** The row's goal control, whichever of its two places shows at this width. */
const control = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^(Goal of .*Change$|Add .* to a goal$)/ });
const categoryPicker = (page: Page, text: string) => rowOf(page, text).getByRole('button', { name: /^(Category of|Add a category to) / });
const list = (page: Page) => page.getByRole('dialog');
const options = (page: Page) => list(page).getByRole('option');
const removeFromGoal = (page: Page) => list(page).getByRole('button', { name: 'Remove from goal' });
const selection = (page: Page) => card(page).getByRole('region', { name: 'Selection' });
const toast = (page: Page) => page.getByRole('region', { name: /^Notifications/ }).getByRole('listitem');
const addName = (text: string) => `Add ${named(booked(text))} to a goal`;
const goalName = (text: string, goal: string) => `Goal of ${named(booked(text))}: ${goal}. Change`;
const tagWrites = (writes: readonly MockRequest[]) => writes.filter(({ path }) => path === '/api/goals/tags').map(({ body }) => body);

async function openPage(page: Page, handlers: MockApi) {
  await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
  const mocked = await mockApi(page, handlers);
  await page.goto('/categories');
  await expect(bodyRows(page)).toHaveCount(25);
  return mocked;
}

/** `handlers` with `route` answered by `answer`, which gets the original handler. */
function answered(
  handlers: MockApi,
  route: string,
  answer: (request: MockRequest, original: MockHandler) => ReturnType<MockHandler>,
): MockApi {
  const original = handlers[route];
  if (original === undefined) throw new Error(`The mock answers ${route}.`);
  return { ...handlers, [route]: (request) => answer(request, original) };
}

/** A promise that `release` resolves. */
function gate() {
  let release: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release: () => release() };
}

test.describe('goals in the transactions table', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a row is tagged by keyboard, moved and taken off its goal, and shows it at once without a toast', async ({ page }) => {
    const slow = gate();
    const api = taggingApi({ today, goals: [holiday, { ...laptop, name: 'Zoo', archived: false }] });
    const { writes } = await openPage(
      page,
      answered(api.handlers, 'PUT /api/goals/tags', async (request, original) => {
        await slow.opened;
        return original(request);
      }),
    );
    const rentGoal = control(page, 'Rent November');
    await expect(card(page).getByRole('columnheader', { name: 'Goal', exact: true })).toBeVisible();
    await expect(rentGoal).toHaveAccessibleName(addName('Rent November'));
    await rentGoal.focus();
    await page.keyboard.press('Enter');
    await expect(list(page).getByRole('combobox', { name: 'Find a goal' })).toBeFocused();
    await expect(options(page)).toHaveText(['Holiday', 'Zoo']);
    await expect(removeFromGoal(page)).toHaveCount(0);
    await page.keyboard.type('hol');
    await expect(options(page)).toHaveText(['Holiday']);
    await page.keyboard.press('Enter');
    // The answer is still held back.
    await expect(rentGoal).toHaveAccessibleName(goalName('Rent November', 'Holiday'));
    await expect(rentGoal).toHaveText('Holiday');
    await expect(rentGoal).toBeFocused();
    expect(api.tags.size).toBe(0);
    slow.release();
    await expect.poll(() => api.tags.get(rent.id)?.id).toBe(holiday.id);

    await rentGoal.click();
    await expect(options(page).filter({ hasText: 'Holiday' })).toHaveAttribute('data-checked', 'true');
    await options(page).filter({ hasText: 'Zoo' }).click();
    await expect(rentGoal).toHaveAccessibleName(goalName('Rent November', 'Zoo'));
    await expect(rentGoal).toBeFocused();
    await rentGoal.click();
    await removeFromGoal(page).click();
    await expect(rentGoal).toHaveAccessibleName(addName('Rent November'));
    await expect(rentGoal).toBeFocused();
    await expect.poll(() => api.tags.size).toBe(0);
    expect(tagWrites(writes)).toEqual([holiday.id, laptop.id, null].map((goalId) => ({ bookings: [rent.id], goalId })));
    await expect(toast(page)).toHaveCount(0);
  });

  test('a row offers the active goals in its currency and on its account, and one without any shows no control', async ({ page }) => {
    await openPage(page, taggingApi({ today, goals: everyGoal }).handlers);
    await control(page, 'Rent November').click();
    await expect(options(page)).toHaveText(['Holiday']);
    await page.keyboard.press('Escape');
    await expect(control(page, 'Rent November')).toBeFocused();
    await control(page, saved.description ?? '').click();
    await expect(options(page)).toHaveText(['Bicycle', 'Holiday']);
    await list(page).getByRole('combobox', { name: 'Find a goal' }).fill('xyz');
    await expect(list(page).getByText('No goal called “xyz”', { exact: true })).toBeVisible();
    await expect(categoryPicker(page, 'Testshop Online')).toHaveCount(0);
    await expect(control(page, 'Testshop Online')).toHaveCount(0);

    await openPage(page, taggingApi({ today, goals: [bicycle] }).handlers);
    await expect(control(page, saved.description ?? '')).toBeVisible();
    await expect(categoryPicker(page, 'Rent November')).toBeVisible();
    await expect(control(page, 'Rent November')).toHaveCount(0);
  });

  test('a row on an archived goal can only be taken off it, and the focus then goes to its category', async ({ page }) => {
    const api = taggingApi({ today, goals: [bicycle, laptop], tags: { [rent.id]: { id: laptop.id, source: 'user' } } });
    const { writes } = await openPage(page, api.handlers);
    await expect(control(page, 'Rent November')).toHaveAccessibleName(goalName('Rent November', 'Laptop'));
    await control(page, 'Rent November').click();
    await expect(removeFromGoal(page)).toBeFocused();
    await expect(list(page).getByRole('combobox')).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(control(page, 'Rent November')).toHaveCount(0);
    await expect(categoryPicker(page, 'Rent November')).toBeFocused();
    expect(tagWrites(writes)).toEqual([{ bookings: [rent.id], goalId: null }]);
  });

  test('an automatic tag looks like any other, and picking its goal again confirms it once', async ({ page }) => {
    const tags = { [rent.id]: { id: holiday.id, source: 'model' }, [pizzeria.id]: { id: holiday.id, source: 'user' } } as const;
    const api = taggingApi({ today, goals: [holiday], tags });
    const { writes } = await openPage(page, api.handlers);
    await expect(control(page, 'Rent November')).toHaveText('Holiday');
    await expect(rowOf(page, 'Rent November').getByText('Automatic')).toHaveCount(0);
    for (const text of ['Pizzeria Beispiel', 'Rent November']) {
      await control(page, text).click();
      await options(page).click();
      await expect(control(page, text)).toBeFocused();
    }
    await expect.poll(() => api.tags.get(rent.id)?.source).toBe('user');
    expect(tagWrites(writes)).toEqual([{ bookings: [rent.id], goalId: holiday.id }]);
  });

  test('a visit to sort bookings starts with those without a category, and tagging one keeps it there', async ({ page }) => {
    const api = taggingApi({ today, goals: [holiday] });
    const unsorted = november.filter((entry) => entry.kind === 'booked' && entry.categoryId === null).length;
    await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
    await mockApi(page, api.handlers);
    await page.goto('/categories?filter=uncategorized');
    await expect(bodyRows(page)).toHaveCount(unsorted);
    await expect(card(page).getByRole('heading', { name: 'Transactions' })).toBeFocused();
    await expect(page).toHaveURL((url) => url.search === '');
    await control(page, 'Rent November').click();
    await options(page).click();
    await expect.poll(() => api.tags.get(rent.id)?.id).toBe(holiday.id);
    await expect(control(page, 'Rent November')).toHaveText('Holiday');
    // The visit has ended with the click, so the heading does not take the focus back.
    await expect(control(page, 'Rent November')).toBeFocused();
    await expect(bodyRows(page)).toHaveCount(unsorted);
  });

  test('a refused tag puts the row back and says why', async ({ page }) => {
    const slow = gate();
    const { handlers } = taggingApi({ today, goals: [holiday], tags: { [pizzeria.id]: { id: holiday.id, source: 'user' } } });
    await openPage(
      page,
      answered(handlers, 'PUT /api/goals/tags', async () => {
        await slow.opened;
        return internalError;
      }),
    );
    await control(page, 'Rent November').click();
    await options(page).click();
    await expect(control(page, 'Rent November')).toHaveText('Holiday');
    slow.release();
    await expect(toast(page).getByText(`Nothing was tagged. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
    await expect(control(page, 'Rent November')).toHaveAccessibleName(addName('Rent November'));
    await control(page, 'Pizzeria Beispiel').click();
    await removeFromGoal(page).click();
    await expect(toast(page).getByText(`Nothing was removed. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
    await expect(control(page, 'Pizzeria Beispiel')).toHaveText('Holiday');
  });

  test('rows tagged one after the other all keep their goal while the first write still runs', async ({ page }) => {
    const slow = gate();
    const api = taggingApi({ today, goals: [holiday] });
    const { writes } = await openPage(
      page,
      answered(api.handlers, 'PUT /api/goals/tags', async (request, original) => {
        await slow.opened;
        return original(request);
      }),
    );
    for (const text of ['Rent November', 'Pizzeria Beispiel']) {
      await control(page, text).click();
      await options(page).click();
      await expect(control(page, text)).toHaveText('Holiday');
      await expect(control(page, text)).toBeFocused();
    }
    await expect(control(page, 'Rent November')).toHaveText('Holiday');
    // One write at a time, so two on the same row cannot overtake each other.
    expect(tagWrites(writes)).toHaveLength(1);
    slow.release();
    await expect.poll(() => [...api.tags.keys()].sort()).toEqual([rent.id, pizzeria.id].sort());
    for (const text of ['Rent November', 'Pizzeria Beispiel']) await expect(control(page, text)).toHaveText('Holiday');
  });

  test('a tag write reads the transactions and the goals of the page again', async ({ page }) => {
    const reads = { transactions: 0, goals: 0 };
    const { handlers } = taggingApi({ today, goals: [holiday] });
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== 'GET') return;
      if (pathname === '/api/transactions') reads.transactions += 1;
      if (pathname === '/api/goals') reads.goals += 1;
    });
    await openPage(page, handlers);
    const before = { ...reads };
    const written = page.waitForResponse((response) => response.url().endsWith('/api/goals/tags') && response.ok());
    await control(page, 'Rent November').click();
    await options(page).click();
    await written;
    await expect.poll(() => reads.transactions).toBeGreaterThan(before.transactions);
    await expect.poll(() => reads.goals).toBeGreaterThan(before.goals);
    await expect(control(page, 'Rent November')).toHaveText('Holiday');
  });

  test('without an active goal that takes bookings the table is as before, and it waits for the goals to say so', async ({ page }) => {
    const slow = gate();
    const goalReads: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/goals')) goalReads.push(pathname);
    });
    const { handlers } = taggingApi({ today, goals: [buffer, laptop], tags: { [rent.id]: { id: laptop.id, source: 'user' } } });
    await page.clock.setFixedTime(new Date(`${today}T10:00:00+01:00`));
    await mockApi(
      page,
      answered(handlers, 'GET /api/goals', async (request, original) => {
        await slow.opened;
        return original(request);
      }),
    );
    const transactions = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/transactions');
    await page.goto('/categories');
    await transactions;
    await expect(card(page).getByRole('status', { name: 'Transactions, loading' })).toBeVisible();
    await expect(card(page).getByRole('table')).toHaveCount(0);
    slow.release();
    await expect(bodyRows(page)).toHaveCount(25);
    // The first head cell holds the checkbox for the whole page.
    await expect(card(page).getByRole('columnheader')).toHaveText(['', 'Date', 'Description', 'Category', 'Amount']);
    await expect(card(page).getByRole('table').getByRole('button', { name: /goal/i })).toHaveCount(0);
    await rowOf(page, 'Rent November').getByRole('checkbox').check();
    await expect(selection(page).getByRole('button')).toHaveText(['Set category', 'Clear selection']);
    expect(new Set(goalReads)).toEqual(new Set(['/api/goals']));
  });

  test('goals that cannot be read leave the table as it is without them, also while they are read again', async ({ page }) => {
    const { handlers } = taggingApi({ today, goals: [holiday] });
    const later = gate();
    // The app tries a failed read twice more before it gives up.
    const triesPerRead = 3;
    let tries = 0;
    await openPage(page, {
      ...handlers,
      'GET /api/goals': async () => {
        tries += 1;
        if (tries > triesPerRead) await later.opened;
        return internalError;
      },
    });
    await expect(categoryPicker(page, 'Rent November')).toBeVisible();
    await expect(control(page, 'Rent November')).toHaveCount(0);
    await expect(card(page).getByRole('alert')).toHaveCount(0);
    await categoryPicker(page, 'Rent November').click();
    await expect(list(page)).toBeVisible();
    // The page reads its data again when the user comes back to it, once the first read has given up.
    await expect
      .poll(
        async () => {
          if (tries === triesPerRead) await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
          return tries;
        },
        { timeout: 15_000 },
      )
      .toBe(triesPerRead + 1);
    await expect(list(page)).toBeVisible();
    await expect(bodyRows(page)).toHaveCount(25);
    later.release();
  });

  test('the selection bar tags every ticked row and takes the tagged ones off their goals', async ({ page }) => {
    const slow = gate();
    const api = taggingApi({ today, goals: everyGoal });
    const { writes } = await openPage(
      page,
      answered(api.handlers, 'PUT /api/goals/tags', async (request, original) => {
        await slow.opened;
        return original(request);
      }),
    );
    const bar = selection(page);
    const setGoal = bar.getByRole('button', { name: 'Set goal' });
    const remove = bar.getByRole('button', { name: 'Remove from goal' });
    const tick = async (...texts: readonly string[]) => {
      for (const text of texts) await rowOf(page, text).getByRole('checkbox').check();
    };
    await tick('Rent November', 'Pizzeria Beispiel');
    await expect(remove).toHaveCount(0);
    await setGoal.click();
    await expect(options(page)).toHaveText(['Holiday']);
    await expect(removeFromGoal(page)).toHaveCount(0);
    await options(page).click();
    await expect(setGoal).toHaveAttribute('aria-disabled', 'true');
    await expect(setGoal).toHaveAccessibleDescription('');
    slow.release();
    await expect(bar).toHaveCount(0);
    await expect(card(page).getByRole('heading', { name: 'Transactions' })).toBeFocused();
    for (const text of ['Rent November', 'Pizzeria Beispiel']) await expect(control(page, text)).toHaveText('Holiday');

    await tick('Rent November', 'Testbahn Ticket');
    await remove.click();
    await expect(bar).toHaveCount(0);
    await expect(control(page, 'Rent November')).toHaveAccessibleName(addName('Rent November'));
    expect(tagWrites(writes)).toEqual([
      { bookings: expect.arrayContaining([rent.id, pizzeria.id]), goalId: holiday.id },
      { bookings: [rent.id], goalId: null },
    ]);
    await expect(toast(page)).toHaveCount(0);
  });

  test('Set goal is inactive and says why when no goal fits every ticked row, and a refusal keeps the selection', async ({ page }) => {
    const tags = { [saved.id]: { id: bicycle.id, source: 'user' } } as const;
    const { handlers } = taggingApi({ today, goals: [bicycle], tags });
    await openPage(page, { ...handlers, 'PUT /api/goals/tags': () => internalError });
    const bar = selection(page);
    const setGoal = bar.getByRole('button', { name: 'Set goal' });
    await rowOf(page, saved.description ?? '')
      .getByRole('checkbox')
      .check();
    await setGoal.click();
    await expect(options(page)).toHaveText(['Bicycle']);
    await page.keyboard.press('Escape');
    await rowOf(page, 'Rent November').getByRole('checkbox').check();
    await expect(setGoal).toHaveAttribute('aria-disabled', 'true');
    await expect(setGoal).toHaveAccessibleDescription('No goal fits all selected bookings');
    await setGoal.focus();
    await page.keyboard.press('Enter');
    await expect(options(page)).toHaveCount(0);

    const remove = bar.getByRole('button', { name: 'Remove from goal' });
    await remove.focus();
    await page.keyboard.press('Enter');
    await expect(toast(page).getByText(`Nothing was removed. ${messageFor('internalError')}`, { exact: true })).toBeVisible();
    await expect(bar.getByText('2 selected', { exact: true })).toBeVisible();
    await expect(remove).toBeFocused();
  });
});

test('on a phone the goal stands beside the category under the description, and a long name does not widen the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = { ...holiday, name: 'Grundstücksverkehrsgenehmigungszuständigkeitsübertragungsverordnung und Notgroschen' };
  const api = taggingApi({ today, goals: [long], tags: { [rent.id]: { id: long.id, source: 'user' } } });
  await openPage(page, api.handlers);
  await expect(card(page).getByRole('columnheader', { name: 'Goal', exact: true })).toBeHidden();
  const [goal, category] = [control(page, 'Pizzeria Beispiel'), categoryPicker(page, 'Pizzeria Beispiel')];
  const [goalBox, categoryBox] = [await goal.boundingBox(), await category.boundingBox()];
  if (goalBox === null || categoryBox === null) throw new Error('A control has no box.');
  expect(goalBox.height).toBe(categoryBox.height);
  expect(goalBox.y).toBe(categoryBox.y);
  expect(goalBox.x).toBeGreaterThanOrEqual(categoryBox.x + categoryBox.width);
  await expect(control(page, 'Rent November')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(
    await card(page)
      .getByRole('table')
      .evaluate((table) => table.scrollWidth - (table.parentElement?.clientWidth ?? 0)),
  ).toBeLessThanOrEqual(0);
  await control(page, 'Rent November').click();
  await expect(removeFromGoal(page)).toBeVisible();
  const box = await list(page).boundingBox();
  if (box === null) throw new Error('The list has no box.');
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(382);
  await removeFromGoal(page).click();
  await expect.poll(() => api.tags.size).toBe(0);
});
