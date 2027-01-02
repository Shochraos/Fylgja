import { expect, type Locator, type Page, test } from '@playwright/test';
import { formatAmount } from '../src/lib/format';
import {
  fixtureBookingAccounts,
  fixtureCategories,
  fixtureEntries,
  fixtureMe,
  fixtureOverview,
  fixtureSpendingTotals,
  fixtureUncategorizedIncome,
  type OverviewResponse,
  type SpendingResponse,
  type ViewOptionsResponse,
} from './support/fixtures';
import { laidOut } from './support/laid-out';
import { categoryApi, fixtureDefaultLayouts, type MockReply, type MockRequest, mockApi } from './support/mock-api';

// The spending card's Flow view against the mocked API on a pinned 18 Nov 2026:
// income on the left, one Total in the middle, the Share view's slices on the
// right, and on either side the savings accounts, other accounts and what
// changed on the counted accounts; which accounts every spending read counts;
// the coverage note, the chart options, hidden amounts and the phone width.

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

const [everyday, savings, joint] = fixtureBookingAccounts;
if (everyday === undefined || savings === undefined || joint === undefined) throw new Error('Three fixture accounts hold bookings.');
/** The accounts that count: every owned one but the savings account. */
const counted = `${everyday.id},${joint.id}`;

// What the spending mock answers for 1 to 18 November on the counted accounts.
const entries = fixtureEntries({ from: '2026-11-01', to: today }, today).filter(({ account }) => account.id !== savings.id);
const spent = fixtureSpendingTotals(entries)
  .filter(({ currency, spentMinor }) => currency === 'EUR' && BigInt(spentMinor) > 0n)
  .reduce((sum, { spentMinor }) => sum + BigInt(spentMinor), 0n);
const income = fixtureUncategorizedIncome(entries)
  .filter(({ currency }) => currency === 'EUR')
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

const categoriesOptions = (changes: Partial<{ groupSmallShares: boolean }>): ViewOptionsResponse => ({
  options: { panelOpen: true, groupSmallShares: true, layout: null, ...changes },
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

/** The Categories page with `overview`, where every account is synced through yesterday unless it says otherwise. */
async function openPageWith(page: Page, overview: OverviewResponse) {
  await page.clock.setFixedTime(now);
  await mockApi(page, { ...categoryApi({ today }).handlers, 'GET /api/overview': () => ok(overview) });
  await page.goto('/categories');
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

type BankAccount = Extract<OverviewResponse['banks'][number]['items'][number], { kind: 'account' }>;

/** The overview with exactly `accounts` as bank accounts, each a copy of the everyday account with its own changes. */
function overviewOf(...accounts: readonly Partial<BankAccount>[]): OverviewResponse {
  const [group] = fixtureOverview.banks;
  const base = group?.items.find((item) => item.id === everyday?.id);
  if (group === undefined || base?.kind !== 'account') throw new Error('The first bank holds the everyday account.');
  return { ...fixtureOverview, banks: [{ ...group, items: accounts.map((change) => ({ ...base, ...change })) }], shared: [] };
}
const giro = { id: everyday.id, displayName: 'Girokonto' };
const rainy = { id: savings.id, displayName: 'Rainy day', accountKind: 'savings' as const };
const holiday = { id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d', displayName: 'Holiday', accountKind: 'savings' as const };

/** A month of `income` and `spending` without categories, with the transfers' net per account ID. */
const monthOf = (income: bigint, spending: bigint, nets: Readonly<Record<string, bigint>>) => () =>
  ok({
    totals: [{ currency: 'EUR', categoryId: categoryId('Groceries'), spentMinor: String(spending), count: 1 }],
    uncategorizedIncome: [{ currency: 'EUR', incomeMinor: String(income), count: 1 }],
    transfers: Object.entries(nets).map(([accountId, net]) => ({ accountId, currency: 'EUR', netMinor: String(net) })),
  } satisfies SpendingResponse);

const node = (card: Locator, label: string) => tabPanel(card, 'Flow').locator(`[data-flow-node][data-label="${label}"]`);
const nodeLabel = (card: Locator, label: string) => tabPanel(card, 'Flow').locator(`[data-flow-label][data-label="${label}"]`);

test.describe('spending flow', () => {
  test('the Flow tab follows Map and shows income, a savings account, spending and what was left over', async ({ page }) => {
    const violations: string[] = [];
    page.on('console', (message) => {
      if (message.text().includes('Content Security Policy')) violations.push(message.text());
    });
    await page.clock.setFixedTime(now);
    await mockApi(page, categoryApi({ today }).handlers);
    await page.goto('/categories');
    const card = chartsCard(page);
    await expect(card.getByRole('tab')).toHaveText(['Share', 'Ranking', 'Over time', 'Map', 'Flow']);
    await card.getByRole('tab', { name: 'Share' }).click();
    const share = await legendNames(card);

    await card.getByRole('tab', { name: 'Flow' }).click();
    const left = income - spent + 50_000n;
    expect(left).toBeGreaterThan(0n);
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(income)}, spending ${euros(spent)}, from Alpha Savings Account ${euros(50_000n)}, left over ${euros(left)}`,
    );
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized', 'From Alpha Savings Account']);
    expect(await sideNames(card, 'middle')).toEqual(['Total']);
    await expect(nodeLabel(card, 'Total')).toContainText(euros(income + 50_000n));
    // The spending side is Share's slices in Share's order, then what was left over.
    expect(await sideNames(card, 'right')).toEqual([...share, 'Left over']);
    // A wide card names each node's amount beside it.
    await expect(nodeLabel(card, 'Left over')).toContainText(euros(left));

    await node(card, 'Left over').locator('rect').first().hover();
    const tooltip = tabPanel(card, 'Flow').locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toContainText('Left over');
    await expect(tooltip).toContainText(euros(left));
    expect(violations).toEqual([]);
  });

  for (const width of [1440, 390])
    test(`the card opens on Flow at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await openPageWith(page, fixtureOverview);
      const card = chartsCard(page);
      await expect(flowImage(card)).toBeVisible();
      await expect(card.getByRole('tab', { name: 'Flow' })).toHaveAttribute('aria-selected', 'true');
    });

  test('a period with only uncategorised income draws it in the currency with the most of it', async ({ page }) => {
    await page.clock.setFixedTime(now);
    await mockApi(page, {
      ...categoryApi({ today }).handlers,
      'GET /api/overview': () => ok(overviewOf(giro)),
      'GET /api/spending': () =>
        ok({
          totals: [],
          uncategorizedIncome: [
            { currency: 'CHF', incomeMinor: '100', count: 1 },
            { currency: 'EUR', incomeMinor: '2500', count: 1 },
          ],
          transfers: [],
        } satisfies SpendingResponse),
    });
    await page.goto('/categories');
    const card = chartsCard(page);
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(2500n)}, spending ${euros(0n)}, left on Girokonto ${euros(2500n)}`,
    );
    await expect(card.getByText(/^Nothing spent from/)).toHaveCount(1);
    for (const name of ['Share', 'Ranking', 'Over time', 'Map']) {
      await card.getByRole('tab', { name }).click();
      await expect(tabPanel(card, name).getByRole('heading', { name: /^Nothing spent from/ })).toBeVisible();
    }
    await card.getByRole('combobox', { name: 'Currency: EUR' }).click();
    await page.getByRole('option', { name: 'CHF' }).click();
    await card.getByRole('tab', { name: 'Flow' }).click();
    await expect(nodeLabel(card, 'Left on Girokonto')).toContainText(formatAmount('100', 'CHF', locale));
  });

  test('a currency with only uncategorised income can be chosen beside the spending in another', async ({ page }) => {
    await page.clock.setFixedTime(now);
    await mockApi(page, {
      ...categoryApi({ today }).handlers,
      'GET /api/overview': () => ok(overviewOf(giro)),
      'GET /api/spending': () =>
        ok({
          totals: [{ currency: 'EUR', categoryId: null, spentMinor: '100', count: 1 }],
          uncategorizedIncome: [{ currency: 'CHF', incomeMinor: '2500', count: 1 }],
          transfers: [],
        } satisfies SpendingResponse),
    });
    await page.goto('/categories');
    const card = chartsCard(page);
    await card.getByRole('combobox', { name: 'Currency: EUR' }).click();
    await page.getByRole('option', { name: 'CHF' }).click();
    await expect(nodeLabel(card, 'Left on Girokonto')).toContainText(formatAmount('2500', 'CHF', locale));
  });

  test('one savings account gives and another takes in the same month', async ({ page }) => {
    const card = await openFlow(page, {
      'GET /api/overview': () => ok(overviewOf(giro, rainy, holiday)),
      // Holiday's 10.00 stays apart although it is under 3 % of the month.
      'GET /api/spending': monthOf(100_000n, 60_000n, { [giro.id]: 19_000n, [rainy.id]: -20_000n, [holiday.id]: 1_000n }),
    });
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized', 'From Rainy day']);
    expect(await sideNames(card, 'right')).toEqual(['Groceries', 'To Holiday', 'Left on Girokonto']);
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(100_000n)}, spending ${euros(60_000n)}, from Rainy day ${euros(20_000n)}, to Holiday ${euros(1_000n)}, left on Girokonto ${euros(59_000n)}`,
    );
    await expect(nodeLabel(card, 'Total')).toContainText(euros(120_000n));
  });

  test('transfers with an account that Fylgja does not read go to other accounts, and the balance covers the rest', async ({ page }) => {
    let net = -30_000n;
    await page.clock.setFixedTime(now);
    await mockApi(page, {
      ...categoryApi({ today }).handlers,
      'GET /api/overview': () => ok(overviewOf(giro)),
      'GET /api/spending': () => monthOf(10_000n, 60_000n, { [giro.id]: net })(),
    });
    await page.goto('/categories');
    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Flow' }).click();
    await expect.poll(() => sideNames(card, 'left')).toEqual(['Uncategorized', 'From Girokonto balance']);
    expect(await sideNames(card, 'right')).toEqual(['Groceries', 'To other accounts']);
    await expect(nodeLabel(card, 'From Girokonto balance')).toContainText(euros(80_000n));

    net = 90_000n;
    await page.reload();
    await card.getByRole('tab', { name: 'Flow' }).click();
    await expect.poll(() => sideNames(card, 'left')).toEqual(['Uncategorized', 'From other accounts']);
    expect(await sideNames(card, 'right')).toEqual(['Groceries', 'Left on Girokonto']);
    await expect(nodeLabel(card, 'Left on Girokonto')).toContainText(euros(40_000n));
  });

  test('a user with only savings accounts keeps the figures of all of them', async ({ page }) => {
    const asked: (string | undefined)[] = [];
    const card = await openFlow(page, {
      'GET /api/overview': () => ok(overviewOf(rainy, holiday)),
      'GET /api/spending': (request) => {
        asked.push(request.query.accounts);
        return monthOf(10_000n, 60_000n, { [rainy.id]: -20_000n })();
      },
    });
    expect(await sideNames(card, 'left')).toEqual(['Uncategorized', 'From balance']);
    expect(await sideNames(card, 'right')).toEqual(['Groceries', 'To other accounts']);
    expect(new Set(asked)).toEqual(new Set([undefined]));
  });

  test('every view counts the same accounts and shows the same spending per category', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const asked = new Map<string, (string | undefined)[]>();
    const api = categoryApi({ today }).handlers;
    const recorded = (path: string) => (request: MockRequest) => {
      asked.set(path, [...(asked.get(path) ?? []), request.query.accounts]);
      return api[path]?.(request) ?? { status: 500, json: {} };
    };
    let answerOverview = () => {};
    const overviewAsked = new Promise<void>((resolve) => {
      answerOverview = resolve;
    });
    await page.clock.setFixedTime(now);
    await mockApi(page, {
      ...api,
      'GET /api/spending': recorded('GET /api/spending'),
      'GET /api/spending/monthly': recorded('GET /api/spending/monthly'),
      'GET /api/overview': async () => {
        await overviewAsked;
        return ok(fixtureOverview);
      },
    });
    await page.goto('/categories');
    // The category manager shows its list but asks for no figures before the accounts are known.
    const manager = page.getByRole('complementary', { name: 'Page settings' }).getByRole('list', { name: 'Your categories' });
    await expect(manager.getByText('Groceries', { exact: true })).toBeVisible();
    expect(asked.size).toBe(0);
    answerOverview();

    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Share' }).click();
    await expect(tabPanel(card, 'Share').getByRole('listitem').first()).toBeVisible();
    const share = await tabPanel(card, 'Share')
      .getByRole('listitem')
      .evaluateAll((items) => items.map((item) => `${item.children[1]?.textContent} ${item.children[3]?.textContent}`));
    await card.getByRole('tab', { name: 'Ranking' }).click();
    await expect(tabPanel(card, 'Ranking').getByRole('listitem')).toHaveCount(share.length);
    const ranking = await tabPanel(card, 'Ranking')
      .getByRole('listitem')
      .evaluateAll((items) => items.map((item) => `${item.children[0]?.textContent} ${item.children[1]?.textContent}`));
    expect([...ranking].sort()).toEqual([...share].sort());
    await card.getByRole('tab', { name: 'Flow' }).click();
    await expect(flowImage(card)).toBeVisible();
    const flow = await tabPanel(card, 'Flow')
      .locator('[data-flow-label="right"]')
      .evaluateAll((labels) => labels.map((element) => [...element.querySelectorAll('span')].map((span) => span.textContent).join(' ')));
    expect(flow.slice(0, share.length)).toEqual(share);
    await card.getByRole('tab', { name: 'Map' }).click();
    await expect(tabPanel(card, 'Map').getByRole('img').first()).toHaveAttribute('aria-label', new RegExp(`Total ${euros(spent)}`));
    await card.getByRole('tab', { name: 'Over time' }).click();
    await expect(tabPanel(card, 'Over time').getByRole('img').first()).toBeVisible();

    expect([...asked.keys()].sort()).toEqual(['GET /api/spending', 'GET /api/spending/monthly']);
    for (const accounts of asked.values()) expect(new Set(accounts)).toEqual(new Set([counted]));
  });

  test('a savings account that is not synced warns while Flow is open', async ({ page }) => {
    await openPageWith(page, overviewOf(giro, { ...rainy, through: '2026-11-05' }));
    const card = chartsCard(page);
    await card.getByRole('tab', { name: 'Share' }).click();
    await expect(tabPanel(card, 'Share').getByRole('listitem').first()).toBeVisible();
    const note = card.getByText(/^Synced from .* to 5 November\. Totals cover only those days\.$/);
    await expect(note).toHaveCount(0);
    await card.getByRole('tab', { name: 'Flow' }).click();
    await expect(note).toBeVisible();
    await card.getByRole('tab', { name: 'Share' }).click();
    await expect(note).toHaveCount(0);
  });

  test('a period with only income leaves all of it over', async ({ page }) => {
    const card = await openFlow(page, {
      'GET /api/spending': spendingWith((answer) => ({
        ...answer,
        totals: [{ currency: 'EUR', categoryId: categoryId('Transport'), spentMinor: '-50000', count: 1 }],
        transfers: [],
      })),
    });
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      `Income ${euros(income + 50_000n)}, spending ${euros(0n)}, left over ${euros(income + 50_000n)}`,
    );
    expect(await sideNames(card, 'left')).toEqual(['Transport', 'Uncategorized']);
    expect(await sideNames(card, 'right')).toEqual(['Left over']);
  });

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
        groupSmallShares
          ? ['Transport', 'Other', 'Uncategorized', 'From Alpha Savings Account']
          : ['Transport', 'Subscriptions', 'Uncategorized', 'From Alpha Savings Account'],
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
    await expect(flowImage(card)).toHaveAttribute(
      'aria-label',
      'Income ••••, spending ••••, from Alpha Savings Account ••••, left over ••••',
    );
    const panel = tabPanel(card, 'Flow');
    await expect(panel).not.toContainText(/\d/);
    const tooltip = panel.locator('.recharts-tooltip-wrapper');
    for (const label of ['From Alpha Savings Account', 'Left over']) {
      await expect(nodeLabel(card, label)).toContainText('••••');
      await node(card, label).locator('rect').first().hover();
      await expect(tooltip).toContainText(label);
      await expect(tooltip).toContainText('••••');
      await expect(tooltip).not.toContainText(/\d/);
    }
  });

  test('on a phone the flow fits the page and names its nodes without amounts', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const card = await openFlow(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const label of ['From Alpha Savings Account', 'Left over']) {
      const name = nodeLabel(card, label).getByText(label, { exact: true });
      await expect(name).toBeVisible();
      const [box, chart] = await laidOut(name, flowImage(card));
      expect(box.x).toBeGreaterThanOrEqual(chart.x);
      expect(box.x + box.width).toBeLessThanOrEqual(chart.x + chart.width);
    }
    await expect(nodeLabel(card, 'Left over').getByText(euros(income - spent + 50_000n), { exact: true })).toBeHidden();
  });
});
