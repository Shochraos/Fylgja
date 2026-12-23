import { expect, type Locator, type Page, test } from '@playwright/test';
import { messageFor } from '../src/lib/auth-messages';
import { formatAmount } from '../src/lib/format';
import {
  fixtureCategories,
  fixtureEntries,
  fixtureMe,
  fixtureSpendingTotals,
  type SpendingTotal,
  type ViewOptionsResponse,
} from './support/fixtures';
import { categoryApi, fixtureDefaultLayouts, type MockApi, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The Categories page's right panel against the stateful category mock on a
// pinned 18 Nov 2026: the category list with this month's figures, the
// built-ins, create, rename, a new hue and delete with their reasons, and the
// two chart options. The hue picker's own cases are in category-hue.spec.ts.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
const { locale } = fixtureMe.preferences;

const ok = (json: unknown): MockReply => ({ status: 200, json });
const euros = (minor: string | bigint) => formatAmount(String(minor), 'EUR', locale);

const novemberTotals = fixtureSpendingTotals(fixtureEntries({ from: '2026-11-01', to: '2026-11-30' }, today), { pending: false });

function categoryId(name: string): string {
  const category = fixtureCategories.categories.find((item) => item.name === name);
  if (category === undefined) throw new Error(`No fixture category ${name}.`);
  return category.id;
}

/** This month's booked EUR total of a category (`null`: Uncategorized). */
function totalOf(id: string | null): SpendingTotal {
  const total = novemberTotals.find((item) => item.categoryId === id && item.currency === 'EUR' && !item.pending);
  if (total === undefined) throw new Error(`No November total for ${id}.`);
  return total;
}

const figuresOf = (total: SpendingTotal) => `${total.count} this month · ${euros(total.spentMinor)}`;

const panel = (page: Page) => page.getByRole('complementary', { name: 'Page settings' });
const manager = (page: Page) => panel(page).getByRole('region', { name: 'Categories', exact: true });
const ownList = (page: Page) => manager(page).getByRole('list', { name: 'Your categories' });
const builtInList = (page: Page) => manager(page).getByRole('list', { name: 'Built in' });
const rowOf = (list: Locator, name: string) => list.getByRole('listitem').filter({ has: list.page().getByText(name, { exact: true }) });
const actions = (page: Page, name: string) => manager(page).getByRole('button', { name: `Actions for ${name}`, exact: true });
const nameInput = (page: Page) => manager(page).getByRole('textbox', { name: 'New category name' });
const createError = (page: Page) => manager(page).getByRole('alert');
const options = (page: Page) => panel(page).getByRole('region', { name: 'Charts' });
const toggle = (page: Page, name: string) => options(page).getByRole('switch', { name, exact: true });
const chartsLegend = (page: Page) =>
  page
    .getByRole('main')
    .getByRole('region', { name: 'Where the money went' })
    .getByRole('tabpanel', { name: 'Share' })
    .getByRole('listitem');

const categoryWrites = (writes: readonly MockRequest[]) =>
  writes.filter((write) => write.path.startsWith('/api/categories')).map(({ method, path, body }) => ({ method, path, body }));

async function openPage(page: Page, overrides: Partial<MockApi> = {}) {
  await page.clock.setFixedTime(now);
  const mocked = await mockApi(page, { ...categoryApi({ today }).handlers, ...overrides });
  await page.goto('/categories');
  await expect(rowOf(ownList(page), 'Groceries')).toBeVisible();
  return mocked;
}

/** Chooses the menu item `item` of the row `name`. */
async function fromMenu(page: Page, name: string, item: string) {
  await actions(page, name).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test.describe('category manager', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('lists the own categories by name with this month’s figures, and the built-ins apart', async ({ page }) => {
    const pets = { id: '0c000000-0000-4000-8000-0000000000aa', name: 'Pets', hue: 10, builtIn: null };
    await openPage(page, categoryApi({ today, categories: [...fixtureCategories.categories, pets] }).handlers);

    const rows = ownList(page).getByRole('listitem');
    await expect(rows).toHaveCount(6);
    await expect(rows.locator('[data-slot=item-title]')).toHaveText([
      'Eating out',
      'Groceries',
      'Housing',
      'Pets',
      'Subscriptions',
      'Transport',
    ]);
    await expect(rowOf(ownList(page), 'Groceries')).toContainText(figuresOf(totalOf(categoryId('Groceries'))));
    // No booking this month: a zero, in the month's currency.
    await expect(rowOf(ownList(page), 'Pets')).toContainText(`0 this month · ${euros(0n)}`);
    await expect(actions(page, 'Groceries')).toBeVisible();

    const builtIn = builtInList(page).getByRole('listitem');
    await expect(builtIn).toHaveCount(2);
    await expect(rowOf(builtInList(page), 'Uncategorized')).toContainText(figuresOf(totalOf(null)));
    await expect(rowOf(builtInList(page), 'Transfer')).toBeVisible();
    await expect(rowOf(builtInList(page), 'Transfer')).not.toContainText('·');
    await expect(builtInList(page).getByText('Cannot be changed', { exact: true })).toHaveCount(2);
    await expect(builtInList(page).getByRole('button')).toHaveCount(0);
  });

  test('hide amounts keeps the counts and masks the amounts', async ({ page }) => {
    await openPage(page, { 'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }) });
    const groceries = totalOf(categoryId('Groceries'));
    await expect(rowOf(ownList(page), 'Groceries')).toContainText(`${groceries.count} this month · ••••`);
    await expect(rowOf(builtInList(page), 'Uncategorized')).toContainText(`${totalOf(null).count} this month · ••••`);
    await expect(manager(page)).not.toContainText('€');
  });

  test('a new category takes its name and the chosen hue', async ({ page }) => {
    const { writes } = await openPage(page);

    const swatch = manager(page).getByRole('button', { name: /^Colour for the new category/ });
    // Its name carries the hue the new category takes: the one furthest from the own categories' hues.
    await expect(swatch).toHaveAccessibleName('Colour for the new category: Indigo, 257 degrees');
    await swatch.click();
    const colours = page.getByRole('group', { name: 'Colour', exact: true });
    await expect(colours.getByRole('slider', { name: 'Hue' })).toHaveAttribute('aria-valuenow', '257');
    const presets = colours.getByRole('radiogroup', { name: 'Preset colours' });
    await expect(presets.getByRole('radio')).toHaveCount(10);
    await expect(presets.getByRole('radio', { checked: true })).toHaveCount(0);
    await presets.getByRole('radio', { name: 'Pink, 10 degrees', exact: true }).click();
    await expect(colours).toHaveCount(0);
    await expect(swatch).toBeFocused();
    await expect(swatch).toHaveAccessibleName('Colour for the new category: Pink, 10 degrees');

    await nameInput(page).fill('Pets');
    await manager(page).getByRole('button', { name: 'Add', exact: true }).click();
    await expect(rowOf(ownList(page), 'Pets')).toBeVisible();
    expect(categoryWrites(writes)).toEqual([{ method: 'POST', path: '/api/categories', body: { name: 'Pets', hue: 10 } }]);
    await expect(nameInput(page)).toHaveValue('');
    await expect(nameInput(page)).toBeFocused();
  });

  test('an empty or taken name shows its reason at the field', async ({ page }) => {
    const { writes } = await openPage(page);

    await nameInput(page).fill('   ');
    await nameInput(page).press('Enter');
    await expect(createError(page)).toHaveText(messageFor('categoryNameInvalid'));
    await expect(nameInput(page)).toHaveAttribute('aria-invalid', 'true');
    expect(categoryWrites(writes)).toEqual([]);

    await nameInput(page).fill('groceries');
    await nameInput(page).press('Enter');
    await expect(createError(page)).toHaveText('You already have a category with this name.');
    expect(categoryWrites(writes)).toEqual([{ method: 'POST', path: '/api/categories', body: { name: 'groceries', hue: 257 } }]);
    await expect(ownList(page).getByRole('listitem')).toHaveCount(5);
  });

  test('a full list refuses another category', async ({ page }) => {
    await openPage(page, { 'POST /api/categories': () => ({ status: 409, json: { error: 'categoryLimitReached' } }) });
    await nameInput(page).fill('Pets');
    await nameInput(page).press('Enter');
    await expect(createError(page)).toHaveText(messageFor('categoryLimitReached'));
  });

  test('Rename turns the row into a form, and Save renames it', async ({ page }) => {
    const { writes } = await openPage(page);

    await fromMenu(page, 'Groceries', 'Rename');
    const name = manager(page).getByRole('textbox', { name: 'Name', exact: true });
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Groceries');
    await expect(manager(page).getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();

    // A taken name stays in the form with its reason.
    await name.fill('Housing');
    await manager(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(manager(page).getByRole('alert')).toHaveText(messageFor('categoryNameTaken'));
    await expect(name).toHaveAttribute('aria-invalid', 'true');

    await name.fill('Food');
    await manager(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(rowOf(ownList(page), 'Food')).toBeVisible();
    await expect(name).toHaveCount(0);
    await expect(actions(page, 'Food')).toBeFocused();
    const id = categoryId('Groceries');
    expect(categoryWrites(writes)).toEqual([
      { method: 'PATCH', path: `/api/categories/${id}`, body: { name: 'Housing' } },
      { method: 'PATCH', path: `/api/categories/${id}`, body: { name: 'Food' } },
    ]);
  });

  test('Change colour saves the new hue, and Cancel saves nothing', async ({ page }) => {
    const { writes } = await openPage(page);

    await fromMenu(page, 'Transport', 'Change colour');
    const colours = manager(page).getByRole('group', { name: 'Colour', exact: true });
    await expect(colours.getByRole('slider', { name: 'Hue' })).toBeFocused();
    await expect(colours.getByRole('radio', { name: 'Magenta, 330 degrees', exact: true })).toHaveAttribute('aria-checked', 'true');
    await manager(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(colours).toHaveCount(0);
    await expect(actions(page, 'Transport')).toBeFocused();
    expect(categoryWrites(writes)).toEqual([]);

    await fromMenu(page, 'Transport', 'Change colour');
    await colours.getByRole('radio', { name: 'Purple, 290 degrees', exact: true }).click();
    await manager(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(colours).toHaveCount(0);
    expect(categoryWrites(writes)).toEqual([{ method: 'PATCH', path: `/api/categories/${categoryId('Transport')}`, body: { hue: 290 } }]);
    await expect(rowOf(ownList(page), 'Transport').locator('.bg-category')).toHaveAttribute('style', /--category-hue:\s*290\b/);
  });

  test('Delete asks first, deletes once and moves the focus to the heading', async ({ page }) => {
    let deletes = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = categoryApi({ today });
    const remove = api.handlers['DELETE /api/categories/:id'];
    if (remove === undefined) throw new Error('The category mock answers DELETE /api/categories/:id.');
    const { writes } = await openPage(page, {
      ...api.handlers,
      'DELETE /api/categories/:id': async (request) => {
        deletes += 1;
        await held;
        return remove(request);
      },
    });

    await fromMenu(page, 'Groceries', 'Delete');
    const dialog = page.getByRole('alertdialog', { name: 'Delete Groceries?' });
    await expect(dialog).toContainText('Its bookings go back to Uncategorized.');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(actions(page, 'Groceries')).toBeFocused();

    await fromMenu(page, 'Groceries', 'Delete');
    const confirm = dialog.getByRole('button', { name: 'Delete category', exact: true });
    await confirm.click();
    await expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await confirm.click({ force: true });
    release();

    await expect(dialog).toHaveCount(0);
    await expect(rowOf(ownList(page), 'Groceries')).toHaveCount(0);
    await expect(manager(page).getByRole('heading', { name: 'Categories', exact: true })).toBeFocused();
    expect(deletes).toBe(1);
    expect(categoryWrites(writes)).toEqual([{ method: 'DELETE', path: `/api/categories/${categoryId('Groceries')}`, body: undefined }]);
  });
});

test.describe('chart options', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('each switch saves the view options and changes the chart', async ({ page }) => {
    const stored: { options: ViewOptionsResponse['options'] } = {
      options: { panelOpen: true, groupSmallShares: true, includePending: false, layout: null },
    };
    const { writes } = await openPage(page, {
      'GET /api/preferences/views/:page': ({ params }) =>
        params.page === 'categories'
          ? ok({ options: stored.options, defaultLayout: fixtureDefaultLayouts.categories })
          : { status: 404, json: { error: 'notFound' } },
      'PUT /api/preferences/views/:page': ({ body }) => {
        stored.options = body as ViewOptionsResponse['options'];
        return ok({ options: stored.options });
      },
    });
    const viewWrites = () => writes.filter((write) => write.path === '/api/preferences/views/categories').map(({ body }) => body);

    await expect(chartsLegend(page).filter({ hasText: 'Other' })).toHaveCount(1);
    await expect(toggle(page, 'Group small shares')).toBeChecked();
    await toggle(page, 'Group small shares').click();
    await expect(toggle(page, 'Group small shares')).not.toBeChecked();
    await expect(chartsLegend(page).filter({ hasText: 'Subscriptions' })).toHaveCount(1);
    await expect(chartsLegend(page).filter({ hasText: 'Other' })).toHaveCount(0);

    await expect(toggle(page, 'Include pending entries')).not.toBeChecked();
    await expect(chartsLegend(page).filter({ hasText: 'Pending' })).toHaveCount(0);
    await toggle(page, 'Include pending entries').click();
    await expect(chartsLegend(page).filter({ hasText: 'Pending' })).toHaveCount(1);

    await expect.poll(() => viewWrites().length).toBe(2);
    expect(viewWrites()).toEqual([
      { panelOpen: true, groupSmallShares: false, includePending: false, layout: null },
      { panelOpen: true, groupSmallShares: false, includePending: true, layout: null },
    ]);
  });
});
