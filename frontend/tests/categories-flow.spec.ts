import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import {
  fixtureCategories,
  fixtureEntries,
  fixtureMe,
  fixtureSpendingTotals,
  fixtureUncategorizedIncome,
  type SpendingResponse,
  type ViewOptionsResponse,
} from './support/fixtures';
import { categoryApi, fixtureDefaultLayouts, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The spending card's Flow view against the mocked API on a pinned 18 Nov 2026:
// income on the left, one Total in the middle, the Share view's slices and what
// was saved on the right; the balancing nodes, the chart options, hidden amounts
// and the phone width.

const today = '2026-11-18';
const now = new Date('2026-11-18T10:00:00+01:00');
const { locale } = fixtureMe.preferences;

const ok = (json: unknown): MockReply => ({ status: 200, json });
const euros = (minor: bigint) => formatAmount(String(minor), 'EUR', locale);

const categoryId = (name: string) => {
  const category = fixtureCategories.categories.find((item) => item.name === name);
  if (category === undefined) throw new Error(`No fixture category ${name}.`);
  return category.id;
};

// What the spending mock answers for 1 to 18 November without pending entries.
const entries = fixtureEntries({ from: '2026-11-01', to: today }, today);
const spent = fixtureSpendingTotals(entries, { pending: false })
  .filter(({ currency, spentMinor }) => currency === 'EUR' && BigInt(spentMinor) > 0n)
  .reduce((sum, { spentMinor }) => sum + BigInt(spentMinor), 0n);
const income = fixtureUncategorizedIncome(entries, { pending: false })
  .filter(({ currency, pending }) => currency === 'EUR' && !pending)
  .reduce((sum, { incomeMinor }) => sum + BigInt(incomeMinor), 0n);

const chartsCard = (page: Page) => page.getByRole('main').getByRole('region', { name: 'Where the money went' });
const tabPanel = (card: Locator, name: string) => card.getByRole('tabpanel', { name });
const flowImage = (card: Locator) => tabPanel(card, 'Flow').getByRole('img').first();

/** The node names of one side, top to bottom as drawn. */
async function sideNames(card: Locator, side: 'left' | 'middle' | 'right'): Promise<string[]> {
  const nodes = await tabPanel(card, 'Flow')
    .locator(`[data-flow-node="${side}"]`)
    .evaluateAll((elements) =>
      elements.map((element) => ({
        label: element.getAttribute('data-label') ?? '',
        top: element.querySelector('rect')?.getBoundingClientRect().top ?? Number.NaN,
      })),
    );
  return nodes.sort((a, b) => a.top - b.top).map(({ label }) => label);
}

/** The Share legend's names in order. */
async function legendNames(card: Locator): Promise<string[]> {
  return await tabPanel(card, 'Share')
    .getByRole('listitem')
    .evaluateAll((items) => items.map((item) => item.children[1]?.textContent ?? ''));
}

const categoriesOptions = (changes: Partial<{ groupSmallShares: boolean; includePending: boolean }>): ViewOptionsResponse => ({
  options: { panelOpen: true, groupSmallShares: true, includePending: false, layout: null, ...changes },
  defaultLayout: fixtureDefaultLayouts.categories,
});
const viewOptionsWith = (options: ViewOptionsResponse) => (request: MockRequest) =>
  request.params.page === 'categories' ? ok(options) : { status: 404, json: { error: 'notFound' } };

/** The spending route of a fresh category mock, with `change` applied to its answer. */
function spendingWith(change: (answer: SpendingResponse, request: MockRequest) => SpendingResponse) {
  const handler = categoryApi({ today }).handlers['GET /api/spending'];
  if (handler === undefined) throw new Error('The category mock answers GET /api/spending.');
  return async (request: MockRequest): Promise<MockReply> => {
    const reply = await handler(request);
    if (reply.status !== 200) return reply;
    return ok(change(reply.json as SpendingResponse, request));
  };
}

async function openFlow(page: Page, overrides: Parameters<typeof mockApi>[1] = {}) {
  await page.clock.setFixedTime(now);
  await mockApi(page, { ...categoryApi({ today }).handlers, ...overrides });
  await page.goto('/categories');
  const card = chartsCard(page);
  await card.getByRole('tab', { name: 'Flow' }).click();
  await expect(flowImage(card)).toBeVisible();
  return card;
}

test.describe('spending flow', () => {
  test('the Flow tab follows Map and shows income, spending and what was saved', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    await page.clock.setFixedTime(now);
    await mockApi(page, categoryApi({ today }).handlers);
    await page.goto('/categories');
    const card = chartsCard(page);
    await expect(card.getByRole('tab')).toHaveText(['Share', 'Ranking', 'Over time', 'Map', 'Flow']);
    const share = await legendNames(card);

    await card.getByRole('tab', { name: 'Flow' }).click();
    expect(income).toBeGreaterThan(spent);
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(income)}, spending ${euros(spent)}, saved ${euros(income - spent)}`,
    );
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized']);
    expect(await sideNames(card, 'middle')).toEqual(['Total']);
    // The spending side is Share's slices in Share's order, then what was saved.
    expect(await sideNames(card, 'right')).toEqual([...share, 'Saved']);
    const panel = tabPanel(card, 'Flow');
    await expect(panel.getByText('From savings')).toHaveCount(0);
    // A wide card names each node's amount beside it.
    await expect(panel.locator('[data-flow-node="right"][data-label="Saved"]')).toContainText(euros(income - spent));

    await panel.locator('[data-flow-node="right"][data-label="Saved"] rect').first().hover();
    const tooltip = panel.locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toContainText('Saved');
    await expect(tooltip).toContainText(euros(income - spent));
    expect(violations).toEqual([]);
  });

  test('spending above income draws the rest from savings', async ({ page }) => {
    const small = 10_000n;
    const card = await openFlow(page, {
      'GET /api/spending': spendingWith((answer) => ({
        ...answer,
        uncategorizedIncome: [{ currency: 'EUR', pending: false, incomeMinor: String(small), count: 1 }],
      })),
    });
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(small)}, spending ${euros(spent)}, ${euros(spent - small)} from savings`,
    );
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized', 'From savings']);
    expect(await sideNames(card, 'right')).not.toContain('Saved');
  });

  test('income equal to spending needs neither saved nor from savings', async ({ page }) => {
    const card = await openFlow(page, {
      'GET /api/spending': spendingWith((answer) => ({
        ...answer,
        uncategorizedIncome: [{ currency: 'EUR', pending: false, incomeMinor: String(spent), count: 1 }],
      })),
    });
    await expect(flowImage(card)).toHaveAttribute('aria-label', `Income ${euros(spent)}, spending ${euros(spent)}, saved ${euros(0n)}`);
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized']);
    expect(await sideNames(card, 'right')).not.toContain('Saved');
  });

  test('a period with only income saves all of it', async ({ page }) => {
    const card = await openFlow(page, {
      'GET /api/spending': spendingWith((answer) => ({
        ...answer,
        totals: [{ currency: 'EUR', categoryId: categoryId('Transport'), pending: false, spentMinor: '-50000', count: 1 }],
      })),
    });
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(income + 50_000n)}, spending ${euros(0n)}, saved ${euros(income + 50_000n)}`,
    );
    expect(await sideNames(card, 'left')).toEqual(['Transport', 'Uncategorized']);
    expect(await sideNames(card, 'right')).toEqual(['Saved']);
  });

  for (const includePending of [true, false]) {
    test(`a pending inflow is ${includePending ? '' : 'not '}income with include pending ${includePending ? 'on' : 'off'}`, async ({
      page,
    }) => {
      const card = await openFlow(page, {
        'GET /api/preferences/views/:page': viewOptionsWith(categoriesOptions({ includePending })),
        // Even an answer that carries pending income draws it only with the option on.
        'GET /api/spending': spendingWith((answer) => ({
          ...answer,
          uncategorizedIncome: [
            ...answer.uncategorizedIncome.filter(({ pending }) => !pending),
            { currency: 'EUR', pending: true, incomeMinor: '5000', count: 1 },
          ],
        })),
      });
      const left = await sideNames(card, 'left');
      if (includePending) expect(left).toEqual(['Uncategorized', 'Pending']);
      else expect(left).toEqual(['Uncategorized']);
    });
  }

  for (const groupSmallShares of [true, false]) {
    test(`small income categories ${groupSmallShares ? 'join Other' : 'stay apart'} with grouping ${groupSmallShares ? 'on' : 'off'}`, async ({
      page,
    }) => {
      // Transport and Subscriptions take in more than they spend: income, never spending.
      const card = await openFlow(page, {
        'GET /api/preferences/views/:page': viewOptionsWith(categoriesOptions({ groupSmallShares })),
        'GET /api/spending': spendingWith((answer) => ({
          ...answer,
          totals: answer.totals.map((total) =>
            total.categoryId === categoryId('Transport')
              ? { ...total, spentMinor: '-200000' }
              : total.categoryId === categoryId('Subscriptions')
                ? { ...total, spentMinor: '-1000' }
                : total,
          ),
        })),
      });
      expect(await sideNames(card, 'left')).toEqual(
        groupSmallShares ? ['Transport', 'Other', 'Uncategorized'] : ['Transport', 'Subscriptions', 'Uncategorized'],
      );
      const right = await sideNames(card, 'right');
      expect(right).not.toContain('Transport');
      expect(right).not.toContain('Subscriptions');
    });
  }

  test('hidden amounts leave no amount in the labels, the tooltip or the text alternative', async ({ page }) => {
    const card = await openFlow(page, {
      'GET /api/auth/me': () => ok({ ...fixtureMe, preferences: { ...fixtureMe.preferences, hideAmounts: true } }),
    });
    await expect(flowImage(card)).toHaveAttribute('aria-label', 'Income ••••, spending ••••, saved ••••');
    const panel = tabPanel(card, 'Flow');
    await expect(panel.locator('[data-flow-node="right"][data-label="Saved"]')).toContainText('••••');
    await expect(panel).not.toContainText(/\d/);
    await panel.locator('[data-flow-node="right"][data-label="Saved"] rect').first().hover();
    const tooltip = panel.locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toContainText('Saved');
    await expect(tooltip).toContainText('••••');
    await expect(tooltip).not.toContainText(/\d/);
  });

  test('on a phone the flow fits the page and names its nodes without amounts', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const card = await openFlow(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const saved = tabPanel(card, 'Flow').locator('[data-flow-node="right"][data-label="Saved"]');
    await expect(saved.getByText('Saved', { exact: true })).toBeVisible();
    await expect(saved.getByText(euros(income - spent), { exact: true })).toBeHidden();
  });
});
